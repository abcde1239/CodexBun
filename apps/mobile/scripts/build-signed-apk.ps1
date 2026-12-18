param([switch]$Arm64Only, [string]$SigningDirectory)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
$mobile = Split-Path -Parent $PSScriptRoot
$repo = (Resolve-Path (Join-Path $mobile '../..')).Path
$output = Join-Path $repo 'build'
$android = Join-Path $mobile 'android'
$abis = if ($Arm64Only) { 'arm64-v8a' } else { 'arm64-v8a,x86_64' }
$sdk = @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, "$env:LOCALAPPDATA/Android/Sdk", 'D:/DevSetup/Android/Sdk') |
    Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'build-tools/37.0.0/apksigner.bat')) } |
    Select-Object -First 1
if (!$sdk) { throw 'Set ANDROID_HOME to the project Android SDK with Build Tools 37.0.0.' }
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$tools = Join-Path $sdk 'build-tools/37.0.0'
$sdkParent = Split-Path -Parent $sdk
$cache = Join-Path $sdkParent 'gradle-cache'
if (!$env:GRADLE_USER_HOME -and (Test-Path -LiteralPath $cache)) { $env:GRADLE_USER_HOME = $cache }
$env:NODE_ENV = 'production'
$env:CI = '1'

$keyDir = if ($SigningDirectory) { (Resolve-Path -LiteralPath $SigningDirectory).Path } else { Join-Path $env:LOCALAPPDATA 'CodexBunSigning' }
$key = Join-Path $keyDir 'companion-local.p12'
$secret = Join-Path $keyDir 'companion-local.dpapi'
if (!(Test-Path -LiteralPath $key) -or !(Test-Path -LiteralPath $secret)) {
    throw 'The existing CodexBun Android signing identity is required for a compatible update.'
}
if (!(Test-Path -LiteralPath (Join-Path $android 'gradlew.bat'))) {
    Push-Location $mobile
    try {
        & vp exec expo prebuild --platform android --no-install
        if ($LASTEXITCODE) { throw 'Expo Android prebuild failed' }
    } finally { Pop-Location }
}
& node (Join-Path $PSScriptRoot 'android-notices.mjs')
if ($LASTEXITCODE) { throw 'Could not prepare Android license notices.' }
$init = Join-Path $sdk 'extras/codexbun/windows/windows-paths.gradle'
if (!(Test-Path -LiteralPath $init)) {
    $init = Join-Path $PSScriptRoot 'windows-paths.gradle'
}
Push-Location $android
$firebaseResources = $null
try {
    $firebaseGradle = @()
    if ($env:CODEXBUN_ANDROID_EXPO_PROJECT_ID -or $env:CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE) {
        if ($env:CODEXBUN_ANDROID_EXPO_PROJECT_ID -notmatch '^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$' -or !$env:CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE) {
            throw 'Provide an Expo project UUID and an absolute Firebase Android client configuration path together.'
        }
        if (![IO.Path]::IsPathRooted($env:CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE)) {
            throw 'The Firebase Android client configuration path must be absolute.'
        }
        $firebaseResources = Join-Path ([IO.Path]::GetTempPath()) ('codexbun-firebase-' + [guid]::NewGuid())
        & node (Join-Path $PSScriptRoot 'firebase-client-resources.mjs') $env:CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE $firebaseResources
        if ($LASTEXITCODE) { throw 'Could not prepare Firebase Android client resources.' }
        $env:CODEXBUN_ANDROID_GENERATED_RES = $firebaseResources
        $firebaseGradle = @('-I', (Join-Path $PSScriptRoot 'firebase-client.gradle'))
    }
    & .\gradlew.bat --console=plain -I $init @firebaseGradle "-PreactNativeArchitectures=$abis" :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease
    if ($LASTEXITCODE) { throw 'Gradle release build failed' }
} finally {
    if ($firebaseResources) {
        Remove-Item Env:CODEXBUN_ANDROID_GENERATED_RES -ErrorAction SilentlyContinue
        $firebaseFile = Join-Path $firebaseResources 'values/codexbun-firebase.xml'
        if (Test-Path -LiteralPath $firebaseFile) { Remove-Item -LiteralPath $firebaseFile }
        $firebaseValues = Join-Path $firebaseResources 'values'
        if (Test-Path -LiteralPath $firebaseValues) { Remove-Item -LiteralPath $firebaseValues }
        if (Test-Path -LiteralPath $firebaseResources) { Remove-Item -LiteralPath $firebaseResources }
    }
    Pop-Location
}

$releaseApk = Join-Path $android 'app/build/outputs/apk/release/app-release.apk'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[void][IO.Directory]::CreateDirectory($output)
$candidate = Join-Path $output ('.android-' + [guid]::NewGuid() + '.apk')
$name = if ($Arm64Only) { 'CodexBun-Android-arm64.apk' } else { 'CodexBun-Android.apk' }
$target = Join-Path $output $name
try {
    $credential = [pscredential]::new('local', ((Get-Content -Raw -LiteralPath $secret).Trim() | ConvertTo-SecureString))
    $env:CB_LOCAL_SIGN_PASS = $credential.GetNetworkCredential().Password
    & "$tools/apksigner.bat" sign --ks $key --ks-key-alias codexbun-companion --ks-pass env:CB_LOCAL_SIGN_PASS --v4-signing-enabled false --out $candidate $releaseApk
    if ($LASTEXITCODE) { throw 'APK signing failed' }
    Remove-Item Env:CB_LOCAL_SIGN_PASS
    & "$tools/apksigner.bat" verify --verbose $candidate
    if ($LASTEXITCODE) { throw 'APK verification failed' }
    & "$tools/zipalign.exe" -c -P 16 4 $candidate
    if ($LASTEXITCODE) { throw 'APK alignment check failed' }
    $archive = [IO.Compression.ZipFile]::OpenRead($candidate)
    try {
        $notice = $archive.GetEntry('assets/licenses/CodexBun.txt')
        if (!$notice -or !$notice.Length) { throw 'Missing Android license notices.' }
        $packagedAbis = $archive.Entries | ForEach-Object {
            if ($_.FullName -match '^lib/([^/]+)/[^/]+\.so$') { $Matches[1] }
        } | Sort-Object -Unique
        if (($packagedAbis -join ',') -ne $abis) { throw "Unexpected native architectures in APK: $packagedAbis" }
        foreach ($entry in $archive.Entries) {
            if ($entry.FullName -match '(?:^|/)(?:\.env(?:\.[^/]*)?|binding\.sqlite(?:-(?:wal|shm|journal))?)(?:/|$)') {
                throw 'Android package contains a local configuration file.'
            }
        }
    } finally { $archive.Dispose() }
    & node -e "require('node:fs').renameSync(process.argv[1], process.argv[2])" $candidate $target
    if ($LASTEXITCODE) { throw 'Could not publish the signed APK' }
    if (!$Arm64Only) {
        & node (Join-Path $repo 'scripts/prune-packages.mjs') android
        if ($LASTEXITCODE) { throw 'Old Android package cleanup failed' }
    }
    Write-Output $target
} finally {
    Remove-Item Env:CB_LOCAL_SIGN_PASS -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate }
}
