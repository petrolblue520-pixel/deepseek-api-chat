# 直接调用 Android SDK build-tools 编译 APK（不依赖 Gradle / Node）
# 依赖：JDK 21、Android SDK（build-tools + platform android.jar）
# 注意：aapt2 对含中文的绝对路径不友好，脚本统一用相对路径（先切到 android 目录）
param(
  [string]$Sdk = 'E:\SDK_addedbymyself',
  [string]$JavaHome = 'C:\Program Files\Microsoft\jdk-21.0.7.6-hotspot'
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Invoke-Native {
  param([string]$Exe, [string[]]$Arguments, [string]$Label)
  # Windows PowerShell 5.1 会把原生命令的 stderr 当成错误；这里先捕获再按退出码判断
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & $Exe @Arguments 2>&1
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($output) {
    $output | ForEach-Object { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed (exit $LASTEXITCODE)"
  }
}

# aapt2 在 Windows 上会把 assets 条目写成 assets\www\...；Android 只认 /。
# 规范化交给 normalize_apk.py：同时保证 resources.arsc 保持 stored（Android 11+ 要求）。
function Find-Python {
  $candidates = @(
    'C:\Users\73605\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe',
    'python.exe'
  )
  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) { return $candidate }
    $command = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
  }
  throw 'Python 3 not found (needed to normalize APK entries)'
}

if (-not (Test-Path $JavaHome)) { throw "JDK not found: $JavaHome" }
if (-not (Test-Path $Sdk)) { throw "Android SDK not found: $Sdk" }
$env:JAVA_HOME = $JavaHome
$env:PATH = "$JavaHome\bin;$env:PATH"

$buildTools = Get-ChildItem (Join-Path $Sdk 'build-tools') -Directory |
  Sort-Object { [version]$_.Name } -Descending |
  Select-Object -First 1
if (-not $buildTools) { throw 'No build-tools in Android SDK' }
$platform = Get-ChildItem (Join-Path $Sdk 'platforms') -Directory |
  Where-Object { Test-Path (Join-Path $_.FullName 'android.jar') } |
  Sort-Object Name -Descending |
  Select-Object -First 1
if (-not $platform) { throw 'No Android platform (android.jar) in SDK' }
$androidJar = Join-Path $platform.FullName 'android.jar'
$bt = $buildTools.FullName
Write-Host "SDK: $Sdk"
Write-Host "build-tools: $($buildTools.Name)"
Write-Host "platform: $($platform.Name)"
$python = Find-Python
Write-Host "python: $python"

if (-not (Test-Path 'debug.keystore')) {
  $userDebug = Join-Path $env:USERPROFILE '.android\debug.keystore'
  if (Test-Path $userDebug) {
    Copy-Item $userDebug 'debug.keystore'
  } else {
    Invoke-Native (Join-Path $JavaHome 'bin\keytool.exe') @(
      '-genkeypair', '-keystore', 'debug.keystore', '-storepass', 'android',
      '-alias', 'androiddebugkey', '-keypass', 'android',
      '-dname', 'CN=Android Debug,O=Android,C=US',
      '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000'
    ) 'generate keystore'
  }
}

if (Test-Path 'build') { Remove-Item 'build' -Recurse -Force }
New-Item -ItemType Directory 'build\classes' -Force | Out-Null
New-Item -ItemType Directory 'build\dex' -Force | Out-Null
New-Item -ItemType Directory 'build\gen' -Force | Out-Null

# 1. 把最新构建的 Web 产物放进 assets/www
if (Test-Path 'assets') { Remove-Item 'assets' -Recurse -Force }
New-Item -ItemType Directory 'assets' | Out-Null
Copy-Item '..\official-chat-demo\dist' 'assets\www' -Recurse
if (-not (Test-Path 'assets\www\index.html')) {
  throw 'Missing assets/www/index.html (build the web app first)'
}

# 2. 图标
New-Item -ItemType Directory 'res\mipmap-xxxhdpi' -Force | Out-Null
Copy-Item '..\official-chat-demo\public\icons\icon-192.png' 'res\mipmap-xxxhdpi\ic_launcher.png' -Force

# 3. 编译资源 + 链接清单/资产（全部用相对路径）
Invoke-Native (Join-Path $bt 'aapt2.exe') @('compile', '--dir', 'res', '-o', 'build\res.zip') 'aapt2 compile'
Invoke-Native (Join-Path $bt 'aapt2.exe') @(
  'link', '-o', 'build\unsigned.apk',
  '-I', $androidJar,
  '--manifest', 'AndroidManifest.xml',
  '-A', 'assets',
  '--java', 'build\gen',
  '--min-sdk-version', '26',
  '--target-sdk-version', '34',
  'build\res.zip'
) 'aapt2 link'

# 4. 编译 Java 并转 dex
# 注意：这里逐个列源文件，新增 .java 必须加进来（PhotoProvider 是拍照用的 ContentProvider）
Invoke-Native (Join-Path $JavaHome 'bin\javac.exe') @(
  '--release', '11',
  '-classpath', $androidJar,
  '-d', 'build\classes',
  'java\com\deepseek\apiclient\MainActivity.java',
  'java\com\deepseek\apiclient\LocalServer.java',
  'java\com\deepseek\apiclient\PhotoProvider.java'
) 'javac'

$classFiles = @(Get-ChildItem 'build\classes' -Recurse -Filter '*.class' |
  ForEach-Object { $_.FullName.Substring($root.Length + 1) })
if (-not $classFiles) { throw 'No .class produced' }
Invoke-Native (Join-Path $bt 'd8.bat') (@(
  '--lib', $androidJar, '--min-api', '26', '--output', 'build\dex'
) + $classFiles) 'd8'

# 5. 把 classes.dex 塞进 APK（.NET ZipArchive，避免依赖外部 zip 命令）
$unsigned = Join-Path $root 'build\unsigned.apk'
$zip = [System.IO.Compression.ZipFile]::Open($unsigned, [System.IO.Compression.ZipArchiveMode]::Update)
try {
  $old = $zip.GetEntry('classes.dex')
  if ($old) { $old.Delete() }
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
    $zip,
    (Join-Path $root 'build\dex\classes.dex'),
    'classes.dex',
    [System.IO.Compression.CompressionLevel]::Optimal
  ) | Out-Null
} finally {
  $zip.Dispose()
}

# 6. 规范化条目名（assets 的正斜杠）+ 对齐 + 签名
$normalized = Join-Path $root 'build\normalized.apk'
Invoke-Native $python @((Join-Path $root 'normalize_apk.py'), $unsigned, $normalized) 'normalize apk'
Invoke-Native (Join-Path $bt 'zipalign.exe') @('-f', '-p', '4', 'build\normalized.apk', 'build\aligned.apk') 'zipalign'
if (Test-Path 'DeepSeek-API.apk') { Remove-Item 'DeepSeek-API.apk' -Force }
Invoke-Native (Join-Path $bt 'apksigner.bat') @(
  'sign',
  '--ks', 'debug.keystore',
  '--ks-pass', 'pass:android',
  '--key-pass', 'pass:android',
  '--ks-key-alias', 'androiddebugkey',
  '--min-sdk-version', '26',
  '--out', 'DeepSeek-API.apk',
  'build\aligned.apk'
) 'apksigner sign'

Invoke-Native (Join-Path $bt 'apksigner.bat') @('verify', '--verbose', 'DeepSeek-API.apk') 'apksigner verify'
Invoke-Native (Join-Path $bt 'aapt2.exe') @('dump', 'badging', 'DeepSeek-API.apk') 'aapt2 dump badging'

$size = [math]::Round((Get-Item 'DeepSeek-API.apk').Length / 1MB, 1)
Write-Host ""
Write-Host "APK: $(Join-Path $root 'DeepSeek-API.apk') ($size MB)"
