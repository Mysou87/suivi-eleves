' Lance tools/auto-import.mjs sans ouvrir de fenêtre.
' Appelé par la tâche planifiée Windows « Suivi élèves - mise à jour ».
' Journal : logs\auto-import.log
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = appDir
shell.Run """node"" tools\auto-import.mjs", 0, True
