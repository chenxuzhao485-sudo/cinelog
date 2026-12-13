# 发布静态站到腾讯云托管：每次发布一个独立版本目录，旧版本保留
#   用法：
#     pwsh scripts/deploy-site.ps1              # 自动把版本号 +0.01 并发布
#     pwsh scripts/deploy-site.ps1 -Version 1.02  # 指定版本（可用于回滚指回旧版）
#
# 结构：
#   /              ← 一行跳转，指向当前版本
#   /1.02/         ← 完整的一份静态文件（index.html + js + css）
#   /1.01/         ← 上一版，保留着，随时能回滚
#
# 好处：新版本上线过程中，还在看旧版本的用户不受影响（他们的文件和 API 都不变）

param(
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$versionFile = Join-Path $PSScriptRoot "site-version.txt"
$envId = "inappropriate-wolf-d4cs8c95a6cf9"

# 1) 版本号：不传就读文件 +0.01
if (-not $Version) {
  $current = if (Test-Path $versionFile) { [double](Get-Content $versionFile -Raw).Trim() } else { 1.0 }
  $Version = ("{0:0.00}" -f ($current + 0.01))
}

# 2) 组一份干净的发布目录
$stage = Join-Path $env:TEMP "cinelog-release-$Version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
$verDir = Join-Path $stage $Version
New-Item -ItemType Directory -Path (Join-Path $verDir "js") -Force | Out-Null

Copy-Item (Join-Path $repo "index.html") $verDir -Force
Copy-Item (Join-Path $repo "styles.css") $verDir -Force
Copy-Item (Join-Path $repo "js\*") (Join-Path $verDir "js") -Force -Recurse

# 3) 根目录放一行跳转（带 hash，保持当前页面）
$loader = @"
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>影迹 · CineLog</title>
<script>
  // 跳到当前版本；带 hash 一起转，保持当前页面
  location.replace("/$Version/" + location.hash);
</script>
</head>
<body style="background:#0b0d12;color:#93a0b6;font-family:system-ui;padding:40px">
  正在载入影迹 v$Version …
</body>
</html>
"@
Set-Content -Path (Join-Path $stage "index.html") -Value $loader -Encoding UTF8

# 4) 上传（只新增版本目录 + 覆盖根跳转，旧版本目录不受影响）
Push-Location $stage
$ErrorActionPreference = "Continue"   # tcb 往 stderr 写日志，别当异常
try {
  $out = tcb hosting deploy . / -e $envId 2>&1 | Out-String
  if ($out -match "×") {
    Write-Host $out
    throw "部署失败"
  }
} finally {
  Pop-Location
  $ErrorActionPreference = "Stop"
}

# 5) 记录版本
if ((Test-Path $versionFile) -and ((Get-Content $versionFile -Raw).Trim() -eq $Version)) {
  # 回滚操作，不动版本文件
} else {
  Set-Content -Path $versionFile -Value $Version -Encoding ASCII
}

Write-Host "已发布 v$Version"
Write-Host "  当前入口：https://inappropriate-wolf-d4cs8c95a6cf9-1558973188.tcloudbaseapp.com/"
Write-Host "  这个版本：https://inappropriate-wolf-d4cs8c95a6cf9-1558973188.tcloudbaseapp.com/$Version/"
