#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem, System.Drawing

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$dist = Join-Path $root 'dist'
$framework = if ([Environment]::Is64BitOperatingSystem) { 'Framework64' } else { 'Framework' }
$compiler = Join-Path $env:WINDIR "Microsoft.NET\$framework\v4.0.30319\csc.exe"
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Missing .NET Framework C# compiler.' }

# Use the same explicit plugin contents as the macOS installer.
$manifest = Join-Path $root 'packaging/plugin-files.txt'
if ([IO.File]::GetAttributes($manifest) -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked package list.' }
$plugin = @(Get-Content -LiteralPath $manifest -Encoding UTF8)
$seen = @{}
foreach ($entry in $plugin) {
    if ($entry -notmatch '^(?:\.codex-plugin/)?(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$' -or $seen.ContainsKey($entry)) {
        throw "Invalid or duplicate plugin file: $entry"
    }
    $seen[$entry] = $true
}
if (!$seen.ContainsKey('plugin.json')) { throw 'Missing plugin.json in package list.' }
$files = @('.agents/plugins/marketplace.json', 'README.md', 'OPENIDEA-COMPARISON.md') + @($plugin | ForEach-Object { "plugins/openidea-git/$_" })
foreach ($entry in $files) {
    $path = $root
    foreach ($part in $entry.Split('/')) {
        $path = Join-Path $path $part
        if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing linked package path: $path"
        }
    }
    if (![IO.File]::Exists($path)) { throw "Missing package file: $entry" }
}
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'plugins/openidea-git/plugin.json') | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+(-[0-9a-z.-]+)?$') { throw 'Invalid plugin version.' }

# Draw the 40-unit vector artwork from .codex-plugin/icon.svg with built-in GDI+.
function New-BranchIcon([string]$FileName) {
    $sizes = @(16,24,32,48,64,128,256)
    $writer = [IO.BinaryWriter]::new([IO.File]::Open($FileName,[IO.FileMode]::CreateNew))
    $bg = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Point]::new(8,0),[Drawing.Point]::new(32,40),[Drawing.Color]::FromArgb(88,213,255),[Drawing.Color]::FromArgb(51,86,232))
    $blend = [Drawing.Drawing2D.ColorBlend]::new(3)
    $blend.Colors = @([Drawing.Color]::FromArgb(88,213,255),[Drawing.Color]::FromArgb(20,140,255),[Drawing.Color]::FromArgb(51,86,232))
    $blend.Positions = @(0,0.5,1)
    $bg.InterpolationColors = $blend
    $mint = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(181,250,255))
    $pen = [Drawing.Pen]::new([Drawing.Color]::White,2.9)
    $outline = [Drawing.Drawing2D.GraphicsPath]::new()
    try {
        $outline.AddArc(0,0,22,22,180,90)
        $outline.AddArc(18,0,22,22,270,90)
        $outline.AddArc(18,18,22,22,0,90)
        $outline.AddArc(0,18,22,22,90,90)
        $outline.CloseFigure()
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size,$size)
            $g = [Drawing.Graphics]::FromImage($bitmap)
            $png = [IO.MemoryStream]::new()
            try {
                $g.SmoothingMode = 'AntiAlias'
                $g.PixelOffsetMode = 'Half'
                $g.ScaleTransform($size/40,$size/40)
                $g.FillPath($bg,$outline)
                $g.DrawLine($pen,13,12,13,27)
                $g.DrawBezier($pen,13,25,13,18,27,23,27,14)
                $g.DrawEllipse($pen,10,7,6,6)
                $g.DrawEllipse($pen,10,27,6,6)
                $g.FillEllipse($mint,[single]22.65,[single]6.65,[single]8.7,[single]8.7)
                $bitmap.Save($png,[Drawing.Imaging.ImageFormat]::Png)
                # ICO directory entry followed by image data at the recorded offset.
                $writer.Write([byte]($size % 256))
                $writer.Write([byte]($size % 256))
                $writer.Write([uint16]0)
                $writer.Write([uint16]1)
                $writer.Write([uint16]32)
                $writer.Write([int]$png.Length)
                $writer.Write([int]$offset)
                $next = $writer.BaseStream.Position
                $writer.BaseStream.Position = $offset
                $writer.Write($png.ToArray())
                $offset += $png.Length
                $writer.BaseStream.Position = $next
            } finally { $png.Dispose(); $g.Dispose(); $bitmap.Dispose() }
        }
    } finally {
        $outline.Dispose(); $pen.Dispose(); $mint.Dispose(); $bg.Dispose(); $writer.Dispose()
    }
}

[void][IO.Directory]::CreateDirectory($dist)
if ([IO.File]::GetAttributes($dist) -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked dist directory.' }
$temp = Join-Path $dist ('.build-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
$zipPath = Join-Path $temp 'payload.zip'
$exePath = Join-Path $temp 'setup.exe'
$icoPath = Join-Path $temp 'setup.ico'
try {
    $zip = [IO.Compression.ZipFile]::Open($zipPath,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($entry in $files) {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $root $entry),$entry)
        }
    } finally { $zip.Dispose() }
    New-BranchIcon $icoPath
    $sources = 'Installer.cs','SetupForm.cs','Prerequisites.cs' | ForEach-Object { Join-Path $PSScriptRoot $_ }
    Push-Location -LiteralPath $temp
    try {
        & $compiler /nologo /target:winexe /platform:anycpu /codepage:65001 /optimize+ /out:setup.exe `
            '/resource:payload.zip,payload.zip' /win32icon:setup.ico "/win32manifest:$PSScriptRoot\setup.manifest" `
            '/reference:System.dll,System.Core.dll,System.Windows.Forms.dll,System.Drawing.dll' `
            '/reference:System.IO.Compression.dll,System.IO.Compression.FileSystem.dll,System.Web.Extensions.dll' @sources
        if ($LASTEXITCODE -ne 0 -or ![IO.File]::Exists($exePath)) { throw 'Installer compilation failed.' }
    } finally { Pop-Location }
    $artifacts = [ordered]@{ 'marketplace.zip' = $zipPath; 'Windows-Setup.exe' = $exePath }
    foreach ($suffix in $artifacts.Keys) {
        $name = "OpenIDEA-Git-$version-$suffix"
        $destination = Join-Path $dist $name
        foreach ($target in @($destination,"$destination.sha256")) {
            if ((Test-Path -LiteralPath $target) -and ([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Refusing linked output: $target"
            }
        }
        [IO.File]::Copy($artifacts[$suffix],$destination,$true)
        $hash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::WriteAllText("$destination.sha256","$hash  $name" + [char]10,[Text.Encoding]::ASCII)
        Write-Output "$hash  $destination"
    }
} finally {
    foreach ($part in @($icoPath,$zipPath,$exePath)) { [IO.File]::Delete($part) }
    [IO.Directory]::Delete($temp)
}
