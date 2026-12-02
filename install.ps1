# Install qishui-playlist-repair skill
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Scope Project -Workspace "D:\myrepo"
param(
  [ValidateSet('User', 'Project')]
  [string]$Scope = 'User',
  [string]$Workspace = ''
)

$ErrorActionPreference = 'Stop'
$skillName = 'qishui-playlist-repair'
$src = $PSScriptRoot

if (-not (Test-Path (Join-Path $src 'SKILL.md'))) {
  throw "SKILL.md not found next to install.ps1. Run this script from the skill folder."
}

$front = Get-Content (Join-Path $src 'SKILL.md') -TotalCount 6 -Encoding UTF8
if (-not ($front -match '^name:\s*qishui-playlist-repair')) {
  throw "SKILL.md frontmatter is invalid: name must be qishui-playlist-repair."
}
if (-not ($front -match '^description:')) {
  throw "SKILL.md frontmatter is invalid: description is required."
}

if ($Scope -eq 'Project') {
  if (-not $Workspace) { $Workspace = (Get-Location).Path }
  $root = Join-Path $Workspace '.dsh\skills'
} else {
  $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  $root = Join-Path $dshHome 'skills'
}

$dest = Join-Path $root $skillName
New-Item -ItemType Directory -Force -Path $root | Out-Null
if (Test-Path $dest) {
  Write-Host "Updating existing skill: $dest"
  Remove-Item $dest -Recurse -Force
}
Copy-Item $src $dest -Recurse -Force

Write-Host "Installed: $dest"
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1) Open a new DSH session (the skill catalog is refreshed on session start / watcher invalidation)."
Write-Host "  2) Ask the agent to load the skill 'qishui-playlist-repair'."
Write-Host "  3) Before running, edit config.json if the app paths or screen layout differ:"
Write-Host "     $dest\config.json"
