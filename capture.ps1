# SodaMusic playlist capture + Windows OCR helper.
#
#   capture screenshots : powershell -File capture.ps1 -Config config.json -Work work
#   OCR a directory     : powershell -File capture.ps1 -SkipCapture -OcrDir work/pages -OcrOut work/ocr-pages.json
#   preview only        : powershell -File capture.ps1 -Preview
param(
  [string]$Config = '',
  [string]$Work = '',
  [switch]$Preview,
  [switch]$SkipCapture,
  [string]$OcrDir = '',
  [string]$OcrPattern = '*.png',
  [string]$OcrOut = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Config) { $Config = Join-Path $PSScriptRoot 'config.json' }
if (-not $Work) { $Work = Join-Path $PSScriptRoot 'work' }
$Work = [System.IO.Path]::GetFullPath($Work)
$shots = Join-Path $Work 'shots'
$cfg = Get-Content $Config -Raw -Encoding UTF8 | ConvertFrom-Json

function Invoke-Capture {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class QsCaptureNative {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public const uint WHEEL = 0x0800;
}
"@
  [QsCaptureNative]::SetProcessDPIAware() | Out-Null
  function Save-Screen([string]$path) {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap $vs.Width, $vs.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($vs.Left, $vs.Top, 0, 0, $bmp.Size)
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
  }
  $proc = Get-Process SodaMusic -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $proc) { Write-Error 'SodaMusic window not found. Start the client, open the playlist page, then retry.'; exit 2 }
  $hwnd = $proc.MainWindowHandle
  [QsCaptureNative]::ShowWindow($hwnd, 3) | Out-Null
  Start-Sleep -Milliseconds 500
  [QsCaptureNative]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 800
  New-Item -ItemType Directory -Force -Path $shots | Out-Null
  Get-ChildItem $shots -Filter 'shot-*.png' -ErrorAction SilentlyContinue | Remove-Item -Force
  $pt = $cfg.soda.listPoint
  [QsCaptureNative]::SetCursorPos([int]$pt[0], [int]$pt[1]) | Out-Null
  Start-Sleep -Milliseconds 150
  for ($i = 0; $i -lt 120; $i++) {
    [QsCaptureNative]::mouse_event([QsCaptureNative]::WHEEL, 0, 0, 120, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 25
  }
  Start-Sleep -Milliseconds ([int]$cfg.soda.settleMs)
  if ($Preview) {
    $p = Join-Path $shots 'shot-00.png'
    Save-Screen $p
    Write-Host "preview saved: $p"
    Write-Host 'Check: playlist page visible, first row near the top, columns aligned.'
    return
  }
  $count = [int]$cfg.soda.screenshots
  $notches = [int]$cfg.soda.scrollNotches
  $wait = [int]$cfg.soda.scrollWaitMs
  for ($i = 0; $i -lt $count; $i++) {
    Save-Screen (Join-Path $shots ('shot-{0:D2}.png' -f $i))
    for ($n = 0; $n -lt $notches; $n++) {
      [QsCaptureNative]::mouse_event([QsCaptureNative]::WHEEL, 0, 0, -120, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 30
    }
    Start-Sleep -Milliseconds $wait
  }
  Write-Host "captured: $((Get-ChildItem $shots -Filter 'shot-*.png' | Measure-Object).Count) screenshots -> $shots"
  Write-Host 'Inspect first/last screenshot; re-run if the window lost focus.'
}

function Invoke-Ocr {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
  function Await($WinRtTask, $ResultType) {
    $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    $netTask = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) { throw 'Windows OCR engine unavailable: install zh-Hans OCR language capability.' }
  function Get-Ocr($path) {
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = New-Object System.Collections.ArrayList
    foreach ($line in $res.Lines) {
      $words = New-Object System.Collections.ArrayList
      foreach ($w in $line.Words) {
        $r = $w.BoundingRect
        [void]$words.Add(@{ t = $w.Text; x = [math]::Round($r.X, 1); y = [math]::Round($r.Y, 1); w = [math]::Round($r.Width, 1); h = [math]::Round($r.Height, 1) })
      }
      [void]$lines.Add(@{ text = $line.Text; words = $words })
    }
    return @{ file = (Split-Path $path -Leaf); lines = $lines }
  }
  $files = Get-ChildItem -Path $OcrDir -Filter $OcrPattern | Sort-Object Name
  if (-not $files) { throw "no files matching $OcrPattern in $OcrDir" }
  $all = New-Object System.Collections.ArrayList
  $i = 0
  foreach ($f in $files) {
    [void]$all.Add((Get-Ocr $f.FullName))
    $i++
    Write-Host "OCR $i/$($files.Count): $($f.Name)"
  }
  if (-not $OcrOut) { $OcrOut = Join-Path $Work 'ocr-raw.json' }
  [System.IO.File]::WriteAllText($OcrOut, ($all | ConvertTo-Json -Depth 8 -Compress), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "wrote $OcrOut"
}

if (-not $SkipCapture) { Invoke-Capture }
if ($Preview) { return }
if ($OcrDir) { Invoke-Ocr }
