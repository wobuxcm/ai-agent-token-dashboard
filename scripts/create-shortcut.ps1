$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$vbsPath = Join-Path $scriptDir 'launch-dashboard.vbs'
$icoPath = Join-Path $rootDir 'assets\app-icon.ico'
$fallbackIcoPath = Join-Path $rootDir 'assets\app.ico'
$srcPngPath = Join-Path $rootDir 'assets\app-icon-source.png'
$buildIconScript = Join-Path $scriptDir 'build-icon.ps1'

if (-not (Test-Path -LiteralPath $icoPath)) {
  if ((Test-Path -LiteralPath $srcPngPath) -and (Test-Path -LiteralPath $buildIconScript)) {
    & $buildIconScript -SourceImage $srcPngPath
  } elseif (-not (Test-Path -LiteralPath $fallbackIcoPath)) {
    & node (Join-Path $scriptDir 'generate-icon.mjs')
  }
}
if (-not (Test-Path -LiteralPath $icoPath) -and (Test-Path -LiteralPath $fallbackIcoPath)) {
  $icoPath = $fallbackIcoPath
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'AI用量看板.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$shortcut.Arguments = "//B `"$vbsPath`""
$shortcut.WorkingDirectory = $rootDir
$shortcut.Description = '全机 AI Agent Token 用量看板（纯本地离线）'
if (Test-Path -LiteralPath $icoPath) {
  $shortcut.IconLocation = "$icoPath,0"
}
$shortcut.Save()

# Touch shortcut timestamp and notify Windows Shell to refresh desktop icon cache without restarting Explorer
(Get-Item -LiteralPath $shortcutPath).LastWriteTime = Get-Date
$shellRefreshCode = @"
using System;
using System.Runtime.InteropServices;
public static class ShellIconRefresher {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern void SHChangeNotify(uint wEventId, uint uFlags, string dwItem1, string dwItem2);
    public static void Refresh(string lnkPath) {
        // SHCNE_UPDATEITEM (0x2000) with SHCNF_PATHW (0x0005)
        SHChangeNotify(0x00002000, 0x0005, lnkPath, null);
        // SHCNE_ASSOCCHANGED (0x08000000) with SHCNF_IDLIST (0x0000)
        SHChangeNotify(0x08000000, 0x0000, null, null);
    }
}
"@
Add-Type -TypeDefinition $shellRefreshCode -ErrorAction SilentlyContinue
[ShellIconRefresher]::Refresh($shortcutPath)

$ie4uinit = Join-Path $env:SystemRoot 'System32\ie4uinit.exe'
if (Test-Path -LiteralPath $ie4uinit) {
  & $ie4uinit -show 2>$null
}

Write-Output "Shortcut updated and shell icon cache refreshed: $shortcutPath"
