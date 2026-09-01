# IdleAce 一键发布脚本
# 用法: .\scripts\publish-update.ps1 -Version "1.1.0" -Notes "更新内容描述"

param(
  [Parameter(Mandatory=$true)] [string]$Version,
  [Parameter(Mandatory=$true)] [string]$Notes
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot

Write-Host "=== IdleAce 发布 v$Version ===" -ForegroundColor Cyan

# 1. 更新 package.json 版本号
$pkgPath = Join-Path $ProjectRoot "package.json"
$pkg = Get-Content $pkgPath -Raw | ConvertFrom-Json
$oldVersion = $pkg.version
$pkg.version = $Version
$pkg | ConvertTo-Json -Depth 10 | Set-Content $pkgPath -Encoding UTF8
Write-Host "[1/5] package.json: $oldVersion -> $Version" -ForegroundColor Green

# 2. 打包
Write-Host "[2/5] 打包中..." -ForegroundColor Yellow
Push-Location $ProjectRoot
npm run dist:nsis 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "打包失败" }
Pop-Location
$installer = Get-ChildItem "$ProjectRoot\dist\" -Filter "*$Version*Setup.exe" | Select-Object -First 1
if (-not $installer) { throw "找不到安装包" }
Write-Host "[2/5] 打包完成: $($installer.Name)" -ForegroundColor Green

# 3. 计算 SHA256
Write-Host "[3/5] 计算 SHA256..." -ForegroundColor Yellow
$sha256 = (Get-FileHash $installer.FullName -Algorithm SHA256).Hash.ToLower()
$size = $installer.Length
Write-Host "[3/5] SHA256: $sha256, Size: $size bytes" -ForegroundColor Green

# 4. 上传到服务器
Write-Host "[4/5] 上传到服务器..." -ForegroundColor Yellow
scp $installer.FullName "root@154.8.151.225:/root/opt/idleace-ingest/releases/"
if ($LASTEXITCODE -ne 0) { throw "上传失败" }
Write-Host "[4/5] 上传完成" -ForegroundColor Green

# 5. 更新 versions.json
Write-Host "[5/5] 更新 versions.json..." -ForegroundColor Yellow
$today = Get-Date -Format "yyyy-MM-dd"
$versionJson = @{
  latest = $Version
  minRequired = $Version
  platforms = @{
    win32 = @{
      version = $Version
      url = "http://154.8.151.225/releases/$($installer.Name)"
      sha256 = $sha256
      size = $size
      releaseDate = $today
      notes = $Notes
    }
  }
} | ConvertTo-Json -Depth 5

$tempFile = Join-Path $env:TEMP "idleace-versions-$Version.json"
$versionJson | Set-Content $tempFile -Encoding UTF8
scp $tempFile "root@154.8.151.225:/root/opt/idleace-ingest/releases/versions.json"
Remove-Item $tempFile
Write-Host "[5/5] versions.json 已更新" -ForegroundColor Green

Write-Host ""
Write-Host "=== 发布完成! v$Version ===" -ForegroundColor Cyan
Write-Host "用户下次启动应用时将自动检测到更新。"
