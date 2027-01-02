Option Explicit
Dim shell, paseoCmd, cmd
Set shell = CreateObject("WScript.Shell")
paseoCmd = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\Paseo\resources\bin\paseo.cmd")
cmd = "cmd.exe /c """ & paseoCmd & """ daemon start"
shell.Run cmd, 0, False
