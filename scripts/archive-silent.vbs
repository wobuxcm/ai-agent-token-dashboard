Option Explicit
Dim fso, sh, scriptDir, rootDir, archivePath, nodeExe, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
archivePath = fso.BuildPath(rootDir, "src\cli\archive.mjs")
nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node"

sh.CurrentDirectory = rootDir
cmd = """" & nodeExe & """ """ & archivePath & """"
sh.Run cmd, 0, True
