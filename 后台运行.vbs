Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & root & "\scripts\open-ui.ps1" & Chr(34) & " -NoWindow"
CreateObject("WScript.Shell").Run cmd, 0, False
