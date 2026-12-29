Option Explicit
Dim fso, sh, scriptDir, rootDir, launcherPath, nodeExe, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
launcherPath = fso.BuildPath(rootDir, "src\launcher.mjs")
nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node"

sh.CurrentDirectory = rootDir
cmd = """" & nodeExe & """ """ & launcherPath & """"
sh.Run cmd, 0, False
