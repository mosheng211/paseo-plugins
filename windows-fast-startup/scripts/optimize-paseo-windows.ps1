<#
.SYNOPSIS
    Optimizes Windows Paseo desktop startup to sub-second ("秒开").
.DESCRIPTION
    Layer 1 (Live-safe, survives updates):
      - Enables daemon.keepRunningAfterQuit=true in desktop-settings.json (warm daemon on reopen)
      - Registers hidden Windows Logon task "PaseoDaemonAutoStart" (warm daemon immediately after login)
      - Adds Windows Defender path exclusions for Paseo install and .paseo home
    Layer 2 (Cold-start speedup, ~29-39s -> ~5-6s):
      - Patches app.asar with persistent plugin disk compile cache + higher compiler/launch concurrency
      - Pre-warms %USERPROFILE%\.paseo\plugin-compile-cache\v1\
.PARAMETER Mode
    Live      : Apply Layer 1 + prewarm compile cache + build staged patched app.asar (safe while Paseo runs)
    ApplyAsar : Close Paseo, swap patched app.asar (with automatic backup), and relaunch Paseo
    Status    : Show current optimization status
    Rollback  : Restore original app.asar backup, remove logon task, restore desktop-settings.json
#>
[CmdletBinding()]
param(
    [ValidateSet("Live", "ApplyAsar", "Status", "Rollback")]
    [string]$Mode = "Live"
)

$ErrorActionPreference = "Stop"

$ScriptDir        = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatcherScript    = Join-Path $ScriptDir "paseo-asar-patcher.mjs"
$HiddenVbs        = Join-Path $ScriptDir "start-paseo-daemon-hidden.vbs"
$PaseoInstallDir  = Join-Path $env:LOCALAPPDATA "Programs\Paseo"
$PaseoExe         = Join-Path $PaseoInstallDir "Paseo.exe"
$AsarPath         = Join-Path $PaseoInstallDir "resources\app.asar"
$StagedAsarPath   = Join-Path $PaseoInstallDir "resources\app.asar.fast-startup.staged"
$DesktopSettings  = Join-Path $env:APPDATA "Paseo\desktop-settings.json"
$DesktopBackup    = Join-Path $env:APPDATA "Paseo\desktop-settings.json.bak-fast-startup"
$PaseoHome        = Join-Path $env:USERPROFILE ".paseo"
$TaskName         = "PaseoDaemonAutoStart"

function Set-KeepDaemonRunning {
    if (-not (Test-Path $DesktopSettings)) {
        throw "desktop-settings.json not found at $DesktopSettings"
    }
    if (-not (Test-Path $DesktopBackup)) {
        Copy-Item -Path $DesktopSettings -Destination $DesktopBackup -Force
    }
    $raw = Get-Content -Path $DesktopSettings -Raw -Encoding UTF8
    $json = $raw | ConvertFrom-Json
    if (-not $json.settings) { $json | Add-Member -NotePropertyName settings -NotePropertyValue ([pscustomobject]@{}) }
    if (-not $json.settings.daemon) { $json.settings | Add-Member -NotePropertyName daemon -NotePropertyValue ([pscustomobject]@{}) }
    $json.settings.daemon.keepRunningAfterQuit = $true
    $out = ($json | ConvertTo-Json -Depth 10) + "`n"
    $tmp = "$DesktopSettings.tmp.$PID"
    [System.IO.File]::WriteAllText($tmp, $out, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -Path $tmp -Destination $DesktopSettings -Force
    Write-Host "[OK] desktop-settings.json: keepRunningAfterQuit = true"
}

function Register-LogonDaemonTask {
    $action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$HiddenVbs`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
        -MultipleInstances IgnoreNew
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    Write-Host "[OK] Scheduled Task '$TaskName' registered (AtLogOn, hidden)"
}

function Add-DefenderExclusionsSafe {
    $paths = @($PaseoInstallDir, $PaseoHome) | Where-Object { Test-Path $_ }
    foreach ($p in $paths) {
        try {
            Add-MpPreference -ExclusionPath $p -ErrorAction Stop
            Write-Host "[OK] Defender exclusion added: $p"
        } catch {
            Write-Host "[WARN] Defender exclusion skipped for ${p}: $($_.Exception.Message)"
        }
    }
}

function Show-Status {
    $keep = $false
    if (Test-Path $DesktopSettings) {
        $j = Get-Content -Path $DesktopSettings -Raw | ConvertFrom-Json
        $keep = [bool]$j.settings.daemon.keepRunningAfterQuit
    }
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    $cacheDir = Join-Path $PaseoHome "plugin-compile-cache\v1"
    $cacheCount = if (Test-Path $cacheDir) { (Get-ChildItem -Path $cacheDir -Filter "*.json" -File).Count } else { 0 }
    Write-Host "=== Paseo Windows Fast-Startup Status ==="
    Write-Host ("keepRunningAfterQuit : {0}" -f $keep)
    Write-Host ("Logon Task           : {0}" -f ($(if ($task) { $task.State } else { "Not Installed" })))
    Write-Host ("Compile Cache Files  : {0} ({1})" -f $cacheCount, $cacheDir)
    Write-Host ("Staged Patched ASAR  : {0}" -f (Test-Path $StagedAsarPath))
    Write-Host "--- ASAR Inspect ---"
    & node $PatcherScript --inspect --asar $AsarPath
}

switch ($Mode) {
    "Status" {
        Show-Status
    }
    "Live" {
        Set-KeepDaemonRunning
        Register-LogonDaemonTask
        Add-DefenderExclusionsSafe
        Write-Host "[..] Pre-warming plugin compile cache..."
        & node $PatcherScript --prewarm --asar $AsarPath
        if ($LASTEXITCODE -ne 0) { throw "Prewarm failed with exit code $LASTEXITCODE" }
        Write-Host "[..] Building verified staged app.asar..."
        & node $PatcherScript --build-staged $StagedAsarPath --asar $AsarPath
        if ($LASTEXITCODE -ne 0) { throw "Build staged ASAR failed with exit code $LASTEXITCODE" }
        Write-Host "[OK] Live optimizations complete. Run '-Mode ApplyAsar' from an external PowerShell to activate cold-start ASAR patch."
        Show-Status
    }
    "ApplyAsar" {
        Set-KeepDaemonRunning
        Register-LogonDaemonTask
        Add-DefenderExclusionsSafe

        Write-Host "[..] Stopping Paseo daemon & desktop processes..."
        $paseoCmd = Join-Path $PaseoInstallDir "resources\bin\paseo.cmd"
        if (Test-Path $paseoCmd) {
            & cmd.exe /c "`"$paseoCmd`" daemon stop" 2>$null | Out-Null
        }
        $procs = Get-Process -Name "Paseo" -ErrorAction SilentlyContinue
        if ($procs) {
            $procs | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 1200
        }
        $still = Get-Process -Name "Paseo" -ErrorAction SilentlyContinue
        if ($still) {
            throw "Paseo.exe is still running (PIDs: $(($still.Id) -join ',')). Close Paseo manually and re-run."
        }

        Write-Host "[..] Patching app.asar..."
        & node $PatcherScript --apply --asar $AsarPath
        if ($LASTEXITCODE -ne 0) { throw "ASAR apply failed with exit code $LASTEXITCODE" }
        if (Test-Path $StagedAsarPath) { Remove-Item -Path $StagedAsarPath -Force -ErrorAction SilentlyContinue }

        Write-Host "[..] Pre-warming plugin compile cache..."
        & node $PatcherScript --prewarm --asar $AsarPath

        Write-Host "[..] Launching Paseo..."
        Start-Process -FilePath $PaseoExe
        Show-Status
    }
    "Rollback" {
        $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($task) {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
            Write-Host "[OK] Removed Scheduled Task '$TaskName'"
        }
        if (Test-Path $DesktopBackup) {
            Copy-Item -Path $DesktopBackup -Destination $DesktopSettings -Force
            Write-Host "[OK] Restored desktop-settings.json from backup"
        }
        $procs = Get-Process -Name "Paseo" -ErrorAction SilentlyContinue
        if ($procs) {
            Write-Host "[WARN] Paseo is running; close Paseo and re-run '-Mode Rollback' to restore app.asar backup."
        } else {
            & node $PatcherScript --rollback --asar $AsarPath
        }
        Show-Status
    }
}
