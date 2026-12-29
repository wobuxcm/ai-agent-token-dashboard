param(
  [string]$SourceImage = (Join-Path (Split-Path -Parent $PSScriptRoot) 'assets\app-icon-source.png'),
  [double]$Zoom = 1.00
)

$ErrorActionPreference = 'Stop'
$rootDir = Split-Path -Parent $PSScriptRoot
$assetsDir = Join-Path $rootDir 'assets'
$webDir = Join-Path $rootDir 'src\web'

if (-not (Test-Path -LiteralPath $SourceImage)) {
  throw "Source image not found: $SourceImage"
}

Add-Type -AssemblyName System.Drawing

$csharp = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class DashboardIconBuilder {
    public static byte[] RenderSquirclePngBytes(string inputPath, int size, double zoom) {
        // Supersample small sizes (<=64) at 4x resolution before downsampling for razor-sharp edges
        int workSize = size <= 64 ? size * 4 : (size <= 128 ? size * 2 : size);

        using (var src = new Bitmap(inputPath))
        using (var work = new Bitmap(workSize, workSize, PixelFormat.Format32bppArgb)) {
            using (var g = Graphics.FromImage(work)) {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.CompositingQuality = CompositingQuality.HighQuality;

                double minDim = Math.Min(src.Width, src.Height);
                double cropDim = minDim / zoom;
                float sx = (float)((src.Width - cropDim) * 0.5);
                float sy = (float)((src.Height - cropDim) * 0.5);
                g.DrawImage(
                    src,
                    new RectangleF(0, 0, workSize, workSize),
                    new RectangleF(sx, sy, (float)cropDim, (float)cropDim),
                    GraphicsUnit.Pixel
                );
            }

            var data = work.LockBits(
                new Rectangle(0, 0, workSize, workSize),
                ImageLockMode.ReadWrite,
                PixelFormat.Format32bppArgb
            );

            int stride = data.Stride;
            byte[] buf = new byte[stride * workSize];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);

            double half = workSize * 0.5;
            double radius = workSize * 0.468;
            double n = 4.6;
            // Slightly bolder glass rim on tiny icons so they remain crisp on dark & light wallpapers
            double rimScale = size <= 32 ? 0.016 : (size <= 64 ? 0.012 : 0.009);
            double rimThickness = Math.Max(1.6, workSize * rimScale);
            double rimStrength = size <= 32 ? 0.44 : 0.36;

            for (int y = 0; y < workSize; y++) {
                for (int x = 0; x < workSize; x++) {
                    int idx = y * stride + x * 4;
                    double insideCount = 0.0;
                    double rimSum = 0.0;

                    for (int subY = 0; subY < 4; subY++) {
                        double py = (y + (subY + 0.5) * 0.25) - half;
                        double ay = Math.Abs(py) / radius;
                        double pownY = Math.Pow(ay, n);
                        for (int subX = 0; subX < 4; subX++) {
                            double px = (x + (subX + 0.5) * 0.25) - half;
                            double ax = Math.Abs(px) / radius;
                            double d = Math.Pow(Math.Pow(ax, n) + pownY, 1.0 / n);
                            if (d <= 1.0) {
                                insideCount += 1.0;
                                double distPx = (1.0 - d) * radius;
                                if (distPx < rimThickness) {
                                    double edgeFactor = 1.0 - (distPx / rimThickness);
                                    double dir = ((-py / radius) * 0.65 + (-px / radius) * 0.35 + 1.0) * 0.5;
                                    dir = Math.Max(0.20, Math.Min(1.0, dir));
                                    rimSum += edgeFactor * dir;
                                }
                            }
                        }
                    }

                    double cov = insideCount / 16.0;
                    if (cov <= 0.001) {
                        buf[idx] = 0;
                        buf[idx + 1] = 0;
                        buf[idx + 2] = 0;
                        buf[idx + 3] = 0;
                        continue;
                    }

                    double rim = (rimSum / 16.0) * rimStrength;
                    double b = buf[idx] * (1.0 - rim) + 255.0 * rim;
                    double gCol = buf[idx + 1] * (1.0 - rim) + 255.0 * rim;
                    double r = buf[idx + 2] * (1.0 - rim) + 255.0 * rim;

                    buf[idx] = (byte)Math.Min(255, Math.Round(b));
                    buf[idx + 1] = (byte)Math.Min(255, Math.Round(gCol));
                    buf[idx + 2] = (byte)Math.Min(255, Math.Round(r));
                    buf[idx + 3] = (byte)Math.Min(255, Math.Round(cov * 255.0));
                }
            }

            Marshal.Copy(buf, 0, data.Scan0, buf.Length);
            work.UnlockBits(data);

            Bitmap finalBmp = work;
            if (workSize != size) {
                finalBmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
                using (var g2 = Graphics.FromImage(finalBmp)) {
                    g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g2.SmoothingMode = SmoothingMode.HighQuality;
                    g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g2.CompositingQuality = CompositingQuality.HighQuality;
                    g2.DrawImage(work, new Rectangle(0, 0, size, size), new Rectangle(0, 0, workSize, workSize), GraphicsUnit.Pixel);
                }
            }

            try {
                using (var ms = new MemoryStream()) {
                    finalBmp.Save(ms, ImageFormat.Png);
                    return ms.ToArray();
                }
            } finally {
                if (!ReferenceEquals(finalBmp, work)) {
                    finalBmp.Dispose();
                }
            }
        }
    }

    public static byte[] BuildIco(int[] sizes, byte[][] pngFrames) {
        int count = sizes.Length;
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms)) {
            bw.Write((ushort)0); // reserved
            bw.Write((ushort)1); // ICO type
            bw.Write((ushort)count);

            int offset = 6 + count * 16;
            for (int i = 0; i < count; i++) {
                int sz = sizes[i];
                bw.Write((byte)(sz >= 256 ? 0 : sz));
                bw.Write((byte)(sz >= 256 ? 0 : sz));
                bw.Write((byte)0); // palette
                bw.Write((byte)0); // reserved
                bw.Write((ushort)1); // color planes
                bw.Write((ushort)32); // bits per pixel
                bw.Write((uint)pngFrames[i].Length);
                bw.Write((uint)offset);
                offset += pngFrames[i].Length;
            }
            for (int i = 0; i < count; i++) {
                bw.Write(pngFrames[i]);
            }
            return ms.ToArray();
        }
    }
}
"@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies System.Drawing

if (-not (Test-Path -LiteralPath $assetsDir)) { New-Item -ItemType Directory -Path $assetsDir -Force | Out-Null }
if (-not (Test-Path -LiteralPath $webDir)) { New-Item -ItemType Directory -Path $webDir -Force | Out-Null }

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = @()
$frameMap = @{}

foreach ($sz in $sizes) {
  $bytes = [DashboardIconBuilder]::RenderSquirclePngBytes($SourceImage, $sz, $Zoom)
  $frames += ,$bytes
  $frameMap[$sz] = $bytes
}

$icoBytes = [DashboardIconBuilder]::BuildIco([int[]]$sizes, [byte[][]]$frames)

$appIcoPath = Join-Path $assetsDir 'app.ico'
$shortcutIcoPath = Join-Path $assetsDir 'app-icon.ico'
$webIcoPath = Join-Path $webDir 'favicon.ico'
$webPng256 = Join-Path $webDir 'icon-256.png'
$webPng64 = Join-Path $webDir 'icon-64.png'

[System.IO.File]::WriteAllBytes($appIcoPath, $icoBytes)
[System.IO.File]::WriteAllBytes($shortcutIcoPath, $icoBytes)
[System.IO.File]::WriteAllBytes($webIcoPath, $icoBytes)
[System.IO.File]::WriteAllBytes($webPng256, $frameMap[256])
[System.IO.File]::WriteAllBytes($webPng64, $frameMap[64])

Write-Output "Built multi-resolution ICO ($($sizes -join '/')) -> $shortcutIcoPath & $appIcoPath ($($icoBytes.Length) bytes)"
Write-Output "Synced web icons -> $webIcoPath, $webPng256, $webPng64"
