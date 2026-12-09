# Static-only validation of the Java shell: aapt2 compile/link + javac + d8.
# Deliberately does NOT rebuild the APK, does NOT touch assets/, and does NOT change
# versionCode / versionName. Everything it writes lands in build-static-check/.
# Usage (from the android directory):  .\check-java.ps1
param(
  [string]$Sdk = 'E:\SDK_addedbymyself',
  [string]$JavaHome = 'C:\Program Files\Microsoft\jdk-21.0.7.6-hotspot'
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Invoke-Native {
  param([string]$Exe, [string[]]$Arguments, [string]$Label)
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
Write-Host "build-tools: $($buildTools.Name)  platform: $($platform.Name)"

New-Item -ItemType Directory 'build-static-check\classes' -Force | Out-Null
New-Item -ItemType Directory 'build-static-check\dex' -Force | Out-Null
New-Item -ItemType Directory 'build-static-check\gen' -Force | Out-Null

# 1. resources + manifest + assets (read-only inputs; output goes to build-static-check)
Invoke-Native (Join-Path $bt 'aapt2.exe') @('compile', '--dir', 'res', '-o', 'build-static-check\res.zip') 'aapt2 compile'
Invoke-Native (Join-Path $bt 'aapt2.exe') @(
  'link', '-o', 'build-static-check\linked.apk',
  '-I', $androidJar,
  '--manifest', 'AndroidManifest.xml',
  '-A', 'assets',
  '--java', 'build-static-check\gen',
  '--min-sdk-version', '26',
  '--target-sdk-version', '34',
  'build-static-check\res.zip'
) 'aapt2 link'

# 2. javac —— 源文件清单必须与 build-apk.ps1 保持一致（新增 .java 两边都要加）
Invoke-Native (Join-Path $JavaHome 'bin\javac.exe') @(
  '--release', '11',
  '-classpath', $androidJar,
  '-d', 'build-static-check\classes',
  'java\com\deepseek\apiclient\MainActivity.java',
  'java\com\deepseek\apiclient\LocalServer.java',
  'java\com\deepseek\apiclient\PhotoProvider.java'
) 'javac'

$classFiles = @(Get-ChildItem 'build-static-check\classes' -Recurse -Filter '*.class' |
  ForEach-Object { $_.FullName.Substring($PSScriptRoot.Length + 1) })
if (-not $classFiles) { throw 'No .class produced' }
Write-Host "classes: $($classFiles.Count)"

# 3. d8 -> classes.dex
Invoke-Native (Join-Path $bt 'd8.bat') (@(
  '--lib', $androidJar, '--min-api', '26', '--output', 'build-static-check\dex'
) + $classFiles) 'd8'

$dex = Get-Item 'build-static-check\dex\classes.dex'
$apk = Get-Item 'build-static-check\linked.apk'
Write-Host ""
Write-Host "OK  aapt2 link + javac + d8 passed"
Write-Host "    classes.dex = $($dex.Length) B, linked.apk = $($apk.Length) B (static check only, not shipped)"
