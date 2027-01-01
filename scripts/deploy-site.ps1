# 发布静态站到腾讯云托管
#
# 设计目标：
#   1. 访问地址永远是 https://<域名>/ —— 版本号藏在资源路径里，地址栏不会变
#   2. 每次发布只新增 /assets/<版本>/ 目录，旧版本的资源永不覆盖
#      → 还开着旧页面的用户不会因为"发一半"而白屏
#   3. 根目录的 version.json 供前端检查更新，旧版本会提示切到新版
#
# 用法：
#   pwsh -File scripts\deploy-site.ps1 -Version 2.0.0 -BuildOnly
#   pwsh -File scripts\deploy-site.ps1 -Version 2.0.0

param([string]$Version = "", [switch]$BuildOnly)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$versionFile = Join-Path $PSScriptRoot "site-version.txt"
$envId = "inappropriate-wolf-d4cs8c95a6cf9"

if (-not $Version) {
  $raw = (Get-Content -LiteralPath $versionFile -Raw).Trim()
  if ($raw -notmatch '^\d+\.\d+(\.\d+)?$') { throw "版本文件格式错误" }
  $parts = $raw -split '\.'
  $MAJOR = $parts[0]
  # 兼容旧的 "3.24" 两段式
  $minor = if ($parts.Count -ge 3) { [int]$parts[1] } else { 0 }
  $patch = if ($parts.Count -ge 3) { [int]$parts[2] } elseif ($parts.Count -eq 2) { [int]$parts[1] } else { 0 }
  $Version = "$MAJOR.$minor." + ($patch + 1)
}

if ($Version -notmatch '^\d+\.\d+(\.\d+)?$') {
  throw "版本号必须为数字点分格式"
}

$buildRoot = Join-Path $env:TEMP "cinelog-release-$Version-$([guid]::NewGuid())"
$stage = Join-Path $buildRoot "site"

# ---- 1) 资源目录：assets/<版本>/ ----
$assetDir = Join-Path $stage "assets\$Version"
New-Item -ItemType Directory -Path (Join-Path $assetDir "js") -Force | Out-Null
Copy-Item (Join-Path $repo "styles.css") $assetDir -Force
Copy-Item (Join-Path $repo "js\*") (Join-Path $assetDir "js") -Force -Recurse

# ---- 1.5) 压缩（CDN 不给我们 gzip，只能自己压）----
# 有 esbuild 就压，没网/没装就原样发，不影响功能
$minOut = Join-Path $buildRoot "_min"
try {
  New-Item -ItemType Directory -Path $minOut -Force | Out-Null
  $null = & npx --yes esbuild "$assetDir\js\*.js" --minify --format=esm --charset=utf8 --outdir=$minOut --log-level=error
  if ($LASTEXITCODE -ne 0) { throw "JS 压缩失败" }
  # 主界面合并静态依赖；保留共享的启动请求、灰度排序、影谱和闯关入口。
  $null = & npx --yes esbuild "$assetDir\js\api.js" --bundle --minify --format=esm --charset=utf8 --outfile="$minOut\api.js" --log-level=error
  if ($LASTEXITCODE -ne 0) { throw "启动脚本打包失败" }
  $null = & npx --yes esbuild "$assetDir\js\app.js" --bundle --minify --format=esm --charset=utf8 --external:./api.js --external:./ranking.js --external:./taste-graph.js --external:./oscars.js --external:./timeline.js --outfile="$minOut\app.js" --log-level=error
  if ($LASTEXITCODE -ne 0) { throw "主界面打包失败" }
  $null = & npx --yes esbuild "$assetDir\styles.css" --minify --charset=utf8 --outfile="$minOut\styles.css" --log-level=error
  if (Test-Path (Join-Path $minOut "styles.css")) {
    Copy-Item (Join-Path $minOut "*.css") $assetDir -Force
    Copy-Item (Join-Path $minOut "*.js") (Join-Path $assetDir "js") -Force
    Write-Host "已压缩资源"
  }
} catch {
  Write-Host "跳过压缩（esbuild 不可用）"
}

# 图标：版本无关，放固定路径 /assets/icon/
$iconSrc = Join-Path $repo "assets\icon"
if (Test-Path $iconSrc) {
  $iconDest = Join-Path $stage "assets\icon"
  New-Item -ItemType Directory -Path $iconDest -Force | Out-Null
  foreach ($file in Get-ChildItem $iconSrc -File) {
    # 直接写字节，避免从只读目录继承来的 ACL 让上传失败
    [IO.File]::WriteAllBytes((Join-Path $iconDest $file.Name), [IO.File]::ReadAllBytes($file.FullName))
  }
  # 图标按固定名字上传（改名时才换路径，用来绕 CDN 缓存）
}

# ---- 2) 根 index.html：指向本次版本的资源 ----
$html = [IO.File]::ReadAllText((Join-Path $repo "index.html"), [Text.Encoding]::UTF8)
$html = $html.Replace('href="./styles.css"', "href=`"./assets/$Version/styles.css`"")
$html = $html.Replace('src="./js/app.js"', "src=`"./assets/$Version/js/app.js`"")
$html = $html.Replace('href="./js/app.js"', "href=`"./assets/$Version/js/app.js`"")
$html = $html.Replace('from "./js/api.js"', "from `"./assets/$Version/js/api.js`"")
$html = $html.Replace(
  "</head>",
  "  <script>window.__CINELOG_VERSION__ = `"$Version`";</script>`r`n</head>"
)
[IO.File]::WriteAllText((Join-Path $stage "index.html"), $html, (New-Object Text.UTF8Encoding($false)))

# ---- 3) 版本清单：供前端检查更新 ----
$manifest = @{ version = $Version; at = (Get-Date).ToString("s") } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $stage "version.json"), $manifest, (New-Object Text.UTF8Encoding($false)))
if ($BuildOnly) { Write-Output $stage; return }

# ---- 4) 上传（覆盖根 index.html / version.json，新增 assets/<版本>）----
Push-Location $stage
$ErrorActionPreference = "Continue"
try {
  $out = tcb hosting deploy . / -e $envId 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0 -or $out -match "×") {
    throw "部署失败"
  }
} finally {
  Pop-Location
  $ErrorActionPreference = "Stop"
}

$existing = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { "" }
if ($existing -ne $Version) { Set-Content -Path $versionFile -Value $Version -Encoding ASCII }

Write-Host "已发布 v$Version"
Write-Host "  固定地址：https://inappropriate-wolf-d4cs8c95a6cf9-1558973188.tcloudbaseapp.com/"
Write-Host "  本次资源：/assets/$Version/"
Write-Host ""
Write-Host "别忘了在 CHANGELOG.md 顶部补一条 v$Version" -ForegroundColor Yellow
