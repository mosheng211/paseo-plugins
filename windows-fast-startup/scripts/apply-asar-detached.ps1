$ErrorActionPreference = "Stop"

$ScriptDir      = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatcherScript  = Join-Path $ScriptDir "paseo-asar-patcher.mjs"
$LogPath        = Join-Path $env:USERPROFILE ".paseo\apply-asar.log"
$PaseoInstall   = Join-Path $env:LOCALAPPDATA "Programs\Paseo"
$PaseoExe       = Join-Path $PaseoInstall "Paseo.exe"
$PaseoCmd       = Join-Path $PaseoInstall "resources\bin\paseo.cmd"
$AsarPath       = Join-Path $PaseoInstall "resources\app.asar"
$StagedPath     = Join-Path $PaseoInstall "resources\app.asar.fast-startup.staged"
$TaskName       = "PaseoApplyAsarOnce"

function Write-Log([string]$msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss.fff"), $msg
    Add-Content -Path $LogPath -Value $line -Encoding UTF8
}

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LogPath) | Out-Null
Set-Content -Path $LogPath -Value "" -Encoding UTF8

try {
    Write-Log "Detached ApplyAsar started (PID=$PID). Waiting 4s for caller flush..."
    Start-Sleep -Seconds 4

    Write-Log "Stopping Paseo daemon gracefully..."
    if (Test-Path $PaseoCmd) {
        try { & cmd.exe /c "`"$PaseoCmd`" daemon stop" 2>&1 | Out-Null } catch {}
    }

    Write-Log "Closing Paseo.exe processes..."
    for ($i = 0; $i -lt 20; $i++) {
        $procs = Get-Process -Name "Paseo" -ErrorAction SilentlyContinue
        if (-not $procs) { break }
        if ($i -eq 0) {
            $procs | ForEach-Object { try { $_.CloseMainWindow() | Out-Null } catch {} }
            Start-Sleep -Milliseconds 1200
        } else {
            $procs | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 600
        }
    }

    $remaining = Get-Process -Name "Paseo" -ErrorAction SilentlyContinue
    if ($remaining) {
        throw "Paseo.exe still running after stop attempts: $(($remaining.Id) -join ',')"
    }
    Write-Log "All Paseo.exe processes stopped."

    $inspectRaw = & node $PatcherScript --inspect --asar $AsarPath 2>&1 | Out-String
    $ver = "unknown"
    try {
        $parsed = $inspectRaw | ConvertFrom-Json
        if ($parsed.appVersion) { $ver = $parsed.appVersion }
    } catch {}
    $BackupPath = "$AsarPath.bak-$ver"
    if (-not (Test-Path $BackupPath)) {
        Copy-Item -Path $AsarPath -Destination $BackupPath -Force
        Write-Log "Created backup: $BackupPath"
    } else {
        Write-Log "Backup already exists: $BackupPath"
    }

    $swapped = $false
    for ($attempt = 1; $attempt -le 15; $attempt++) {
        try {
            if (Test-Path $StagedPath) {
                Move-Item -Path $StagedPath -Destination $AsarPath -Force
                $swapped = $true
                Write-Log "Atomically swapped staged ASAR into $AsarPath (attempt $attempt)"
            } else {
                $applyOut = & node $PatcherScript --apply --asar $AsarPath 2>&1 | Out-String
                Write-Log "Applied patch directly: $applyOut"
                $swapped = $true
            }
            break
        } catch {
            Write-Log "Swap attempt $attempt failed: $($_.Exception.Message)"
            Start-Sleep -Milliseconds 800
        }
    }
    if (-not $swapped) {
        throw "Failed to replace $AsarPath after 15 attempts"
    }

    $verifyOut = & node $PatcherScript --inspect --asar $AsarPath 2>&1 | Out-String
    Write-Log "Post-patch inspect: $($verifyOut.Trim())"

    Write-Log "Relaunching Paseo.exe..."
    Start-Process -FilePath $PaseoExe
    Write-Log "Paseo.exe launched successfully."
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    if (-not (Get-Process -Name "Paseo" -ErrorAction SilentlyContinue)) {
        try { Start-Process -FilePath $PaseoExe } catch {}
    }
} finally {
    try {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
        Write-Log "Cleaned up one-shot task $TaskName."
    } catch {}
}
