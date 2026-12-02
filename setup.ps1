# Locate SodaMusic / NetEase CloudMusic and (optionally) export SodaMusic login cookies.
# -Action find     : detect installs/data paths, print JSON, optionally rewrite config.json (-WriteConfig)
# -Action cookies  : briefly close SodaMusic, copy + decrypt its cookie DB, then restart the app (needed for write-back)
param(
  [ValidateSet('find', 'cookies')]
  [string]$Action = 'find',
  [string]$Config = '',
  [string]$Work = '',
  [switch]$WriteConfig
)
$ErrorActionPreference = 'Continue'
if (-not $Config) { $Config = Join-Path $PSScriptRoot 'config.json' }
$Config = [System.IO.Path]::GetFullPath($Config)
if (-not $Work) { $Work = Join-Path $PSScriptRoot 'work' }
$Work = [System.IO.Path]::GetFullPath($Work)
$cfg = $null
if (Test-Path $Config) { $cfg = Get-Content $Config -Raw -Encoding UTF8 | ConvertFrom-Json }
function Expand-CfgPath([string]$p) { if (-not $p) { return '' }; return [Environment]::ExpandEnvironmentVariables($p) }

function Invoke-Find {
  $sodaCandidates = New-Object System.Collections.Generic.List[string]
  $p = Get-Process SodaMusic -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
  if ($p) { $sodaCandidates.Add((Split-Path $p.Path -Parent)) }
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  $run = Get-ItemProperty $runKey -ErrorAction SilentlyContinue
  foreach ($name in @('汽水音乐', 'SodaMusic')) {
    if ($run -and $run.$name) {
      $m = [regex]::Match($run.$name, '"([^"]+\.exe)"')
      if ($m.Success) { $sodaCandidates.Add((Split-Path $m.Groups[1].Value -Parent)) }
    }
  }
  $bases = @(
    'C:\Program Files\Soda Music',
    'C:\Program Files (x86)\Soda Music',
    'D:\Programs\Soda Music',
    (Join-Path $env:LOCALAPPDATA 'Programs\Soda Music'),
    (Join-Path $env:LOCALAPPDATA 'Soda Music')
  )
  foreach ($b in $bases) { if (Test-Path $b) { $sodaCandidates.Add($b) } }

  $sodaAppDir = ''; $launcherDir = ''
  foreach ($c in $sodaCandidates) {
    if (-not $c) { continue }
    if (Test-Path (Join-Path $c 'SodaMusic.exe')) {
      $lcfg = Join-Path $c 'launcher_config.json'
      if (Test-Path $lcfg) {
        $l = Get-Content $lcfg -Raw -Encoding UTF8 | ConvertFrom-Json
        $cur = Expand-CfgPath $l.cur_path
        if ($cur -and (Test-Path (Join-Path $c $cur))) { $sodaAppDir = Join-Path $c $cur; $launcherDir = $c }
      }
      if (-not $sodaAppDir) { $sodaAppDir = $c; $launcherDir = $c }
      break
    }
    $lcfg = Join-Path $c 'launcher_config.json'
    if (Test-Path $lcfg) {
      $l = Get-Content $lcfg -Raw -Encoding UTF8 | ConvertFrom-Json
      $cur = Expand-CfgPath $l.cur_path
      if ($cur -and (Test-Path (Join-Path $c $cur))) { $sodaAppDir = Join-Path $c $cur; $launcherDir = $c; break }
    }
    $exe = Get-ChildItem $c -Filter 'SodaMusic.exe' -Recurse -Depth 2 -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($exe) { $sodaAppDir = Split-Path $exe.FullName -Parent; break }
  }
  $deviceInfo = Join-Path $env:APPDATA 'SodaMusic\DeviceV1'
  $bdms = ''
  if ($sodaAppDir) { $bdms = Join-Path $sodaAppDir 'resources\app.asar.unpacked\bdms.node' }
  $neDataRoot = Join-Path $env:LOCALAPPDATA 'NetEase\CloudMusic'
  $neWebdb = Join-Path $neDataRoot 'Library\webdb.dat'
  $neProcess = Get-Process cloudmusic -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
  $neExe = if ($neProcess) { $neProcess.Path } else { '' }
  Add-Type -AssemblyName System.Windows.Forms
  $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $result = [ordered]@{
    soda = [ordered]@{ appDir = $sodaAppDir; launcherDir = $launcherDir; bdmsNode = $bdms; deviceV1 = $deviceInfo; deviceV1Exists = (Test-Path $deviceInfo) }
    netease = [ordered]@{ exe = $neExe; dataRoot = $neDataRoot; webdb = $neWebdb; webdbExists = (Test-Path $neWebdb) }
    display = [ordered]@{ screen = @($vs.Width, $vs.Height) }
  }
  Write-Output ($result | ConvertTo-Json -Depth 6)
  $problems = @()
  if (-not $sodaAppDir) { $problems += 'SodaMusic install dir not found: set soda.appDir in config.json manually.' }
  elseif (-not (Test-Path $bdms)) { $problems += "bdms.node not found under $sodaAppDir" }
  if (-not (Test-Path $deviceInfo)) { $problems += 'DeviceV1 not found: start SodaMusic once and log in.' }
  if (-not (Test-Path $neWebdb)) { $problems += 'NetEase webdb.dat not found: start NetEase CloudMusic once.' }
  if ($WriteConfig -and $cfg) {
    if ($sodaAppDir) { $cfg.soda.appDir = $sodaAppDir }
    if ($neDataRoot) { $cfg.netease.dataRoot = $neDataRoot }
    [System.IO.File]::WriteAllText($Config, ($cfg | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "config updated: $Config"
  }
  Write-Host ''
  if ($problems.Count -gt 0) { Write-Host 'CHECK:'; foreach ($x in $problems) { Write-Host " - $x" }; exit 2 }
  Write-Host 'OK: all required paths found.'
}

function Invoke-DumpCookies {
  $dataDir = Expand-CfgPath $cfg.soda.dataDir
  $cookieDir = Join-Path $Work 'cookies'
  New-Item -ItemType Directory -Force -Path $cookieDir | Out-Null
  $main = Get-Process SodaMusic -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($main) { $main.CloseMainWindow() | Out-Null; Start-Sleep -Seconds 4 }
  Get-Process SodaMusic -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  if (Get-Process SodaMusic -ErrorAction SilentlyContinue) { Write-Error 'Could not stop SodaMusic; close it manually and retry.'; exit 2 }
  $srcCookies = Join-Path $dataDir 'Network\Cookies'
  $srcState = Join-Path $dataDir 'Local State'
  if (-not (Test-Path $srcCookies)) { Write-Error "Cookies DB not found: $srcCookies"; exit 2 }
  Copy-Item $srcCookies (Join-Path $cookieDir 'Cookies.db') -Force
  Copy-Item $srcState (Join-Path $cookieDir 'Local State') -Force
  $ls = Get-Content (Join-Path $cookieDir 'Local State') -Raw | ConvertFrom-Json
  $blob = [Convert]::FromBase64String($ls.os_crypt.encrypted_key)
  $prefix = [System.Text.Encoding]::ASCII.GetString($blob[0..4])
  if ($prefix -ne 'DPAPI') { Write-Error "Unexpected os_crypt key prefix: $prefix"; exit 2 }
  $dpapi = New-Object byte[] ($blob.Length - 5)
  [Array]::Copy($blob, 5, $dpapi, 0, $blob.Length - 5)
  Add-Type -AssemblyName System.Security
  $key = [System.Security.Cryptography.ProtectedData]::Unprotect($dpapi, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $hex = ($key | ForEach-Object { $_.ToString('X2') }) -join ''
  [System.IO.File]::WriteAllText((Join-Path $cookieDir 'aes-key.hex'), $hex, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "cookies dumped -> $cookieDir"
  $appDir = Expand-CfgPath $cfg.soda.appDir
  if (-not $appDir) { Write-Host 'config.soda.appDir empty: start SodaMusic manually.'; return }
  $exe = Join-Path $appDir 'SodaMusic.exe'
  if (-not (Test-Path $exe)) { Write-Host "SodaMusic.exe not found under $appDir"; return }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.WorkingDirectory = $appDir
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE') | Out-Null
  [System.Diagnostics.Process]::Start($psi) | Out-Null
  Start-Sleep -Seconds 12
  $procs = Get-Process SodaMusic -ErrorAction SilentlyContinue
  Write-Host "restarted SodaMusic: procs=$(if($procs){($procs|Measure-Object).Count}else{0})"
}

if ($Action -eq 'find') { Invoke-Find } else { Invoke-DumpCookies }
