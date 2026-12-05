<#
  Builds the signed জেলে বার্তা Android app and puts it on the download page.
    .\scripts\release-android.ps1 -BaseUrl https://<site>.web.app/ -VersionCode 2 -VersionName 1.0.0
  - The signing key lives in D:\New AI bot\jele-barta-keys (never in git). It is created on the first run.
    BACK IT UP: without the same key, phones cannot update to a new version.
  - Firebase push settings are read from android\firebase-app.json if present (written by scripts\firebase-setup).
  - Output: public\downloads\jele-barta-<version>.apk and public\downloads\latest.json (used by /get and the in-app update check).
#>
param(
  [Parameter(Mandatory = $true)][string]$BaseUrl,
  [int]$VersionCode = 2,
  [string]$VersionName = '1.0.0'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$box = 'D:\New AI bot'
$env:TEMP = Join-Path $box 'tmp'; $env:TMP = $env:TEMP
$env:JAVA_HOME = 'D:\Softwares\FlutterDev\jdk\jdk-21.0.13+9'
$env:ANDROID_HOME = 'D:\Softwares\FlutterDev\android-sdk'; $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = 'D:\Softwares\FlutterDev\gradle'
$gradle = 'D:\Softwares\FlutterDev\gradle\wrapper\dists\gradle-8.14-bin\38aieal9i53h9rfe7vjup95b9\gradle-8.14\bin\gradle.bat'
if (-not $BaseUrl.EndsWith('/')) { $BaseUrl += '/' }

# 1. Signing key (created once).
$keys = Join-Path $box 'jele-barta-keys'
$signing = Join-Path $keys 'signing.properties'
if (-not (Test-Path $signing)) {
  New-Item -ItemType Directory -Force $keys | Out-Null
  $bytes = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $pass = [Convert]::ToBase64String($bytes) -replace '[+/=]', 'x'
  $store = Join-Path $keys 'jele-barta-release.jks'
  $ErrorActionPreference = 'Continue'   # keytool writes progress to stderr; check its exit code instead
  & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore $store -alias jelebarta -keyalg RSA -keysize 4096 -validity 36500 `
    -storepass $pass -keypass $pass -dname 'CN=Jele Barta, O=Jele Barta, C=BD' 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
  $ErrorActionPreference = 'Stop'
  @("storeFile=$($store.Replace('\','/'))", "storePassword=$pass", 'keyAlias=jelebarta', "keyPassword=$pass") | Set-Content -Encoding ascii $signing
  Write-Host "New signing key: $store  (back up the whole folder $keys)"
}

# 2. Build.
$props = @("-PfisherBaseUrl=$BaseUrl", "-PjbSigning=$($signing.Replace('\','/'))", "-PjbVersionCode=$VersionCode", "-PjbVersionName=$VersionName")
$fb = Join-Path $root 'android\firebase-app.json'
if (Test-Path $fb) {
  $c = Get-Content $fb -Raw | ConvertFrom-Json
  $props += "-PfirebaseAppId=$($c.appId)", "-PfirebaseApiKey=$($c.apiKey)", "-PfirebaseProjectId=$($c.projectId)", "-PfirebaseSenderId=$($c.senderId)"
} else { Write-Warning 'android\firebase-app.json not found: the app will work, but SOS alerts will not reach it while it is closed.' }
Push-Location (Join-Path $root 'android')
$ErrorActionPreference = 'Continue'
try { & $gradle --no-daemon -q assembleRelease @props 2>&1 | ForEach-Object { "$_" }; if ($LASTEXITCODE -ne 0) { throw 'Gradle build failed' } } finally { Pop-Location; $ErrorActionPreference = 'Stop' }

# 3. Publish to the download page.
$apk = Join-Path $root 'android\app\build\outputs\apk\release\app-release.apk'
if (-not (Test-Path $apk)) { throw 'Signed APK not found (is the signing key readable?)' }
$dl = Join-Path $root 'public\downloads'
New-Item -ItemType Directory -Force $dl | Out-Null
Get-ChildItem $dl -Filter 'jele-barta-*.apk' | Remove-Item -Force
$name = "jele-barta-$VersionName.apk"
Copy-Item $apk (Join-Path $dl $name) -Force
Copy-Item $apk (Join-Path $dl 'jele-barta.apk') -Force
$size = (Get-Item (Join-Path $dl $name)).Length
$latest = [ordered]@{ versionCode = $VersionCode; versionName = $VersionName; url = "/downloads/$name"; sizeBytes = $size; minAndroid = '8.0'; releasedAt = (Get-Date).ToString('yyyy-MM-dd') }
[IO.File]::WriteAllText((Join-Path $dl 'latest.json'), ($latest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
Write-Host "APK ready: public\downloads\$name ($([math]::Round($size/1MB,1)) MB)"
