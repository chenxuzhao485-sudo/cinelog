param(
  [switch]$Mirror,          # 同时推 Gitee（只在大版本节点用）
  [string]$Message = ""     # 传了就先提交全部改动
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

if ($Message) {
  git add -A
  git commit -m $Message
}

Write-Host "→ GitHub" -ForegroundColor Cyan
git push origin main

if ($Mirror) {
  Write-Host "→ Gitee（大版本镜像）" -ForegroundColor Cyan
  git push gitee main
} else {
  Write-Host "Gitee 跳过（只有大版本才镜像；需要时加 -Mirror）" -ForegroundColor DarkGray
}
