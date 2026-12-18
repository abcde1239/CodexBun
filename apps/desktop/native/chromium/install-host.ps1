# Manages the bundled Chrome native host for the current Windows user.
[CmdletBinding()]
param(
  [ValidateSet('Status', 'Enable', 'Disable', 'Uninstall')][string] $Action = 'Status',
  [string] $BunPath
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.codexbun.shared_tab'
$keyPath = "Software\Google\Chrome\NativeMessagingHosts\$hostName"
$root = Split-Path -Parent $PSScriptRoot
$source = (Split-Path -Leaf $PSScriptRoot) -eq 'chromium'
$runtime = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\bin\bun.exe'))
$extensionManifest = Join-Path $root 'chromium-extension\manifest.json'
if ($source) { $extensionManifest = Join-Path $PSScriptRoot '..\..\..\chromium-extension\manifest.json' }
if ($BunPath -and (-not $source -or $Action -ne 'Enable')) {
  throw 'An explicit Bun runtime is only supported when enabling from the source checkout.'
}
$launcher = Join-Path $PSScriptRoot 'launcher.cmd'
$owner = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CodexBun'
$directory = Join-Path $owner 'ChromiumNativeMessaging'
$disabled = Join-Path $directory 'disabled'
$hash = [Security.Cryptography.SHA256]::Create()
try {
  $ownerId = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($launcher.ToUpperInvariant()))).Replace('-', '').ToLowerInvariant()
  $manifest = Join-Path $directory "$ownerId.json"
  $extension = Get-Content -LiteralPath $extensionManifest -Encoding UTF8 -Raw | ConvertFrom-Json
  $extensionDigest = $hash.ComputeHash([Convert]::FromBase64String($extension.key))
  $extensionId = -join ($extensionDigest[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
} finally { $hash.Dispose() }
if ($source) { $launcher = Join-Path $directory "$ownerId.cmd" }
$origin = "chrome-extension://$extensionId/"
$registry = [Microsoft.Win32.Registry]::CurrentUser

function Assert-OrdinaryPath([string] $Path) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The CodexBun bridge state is redirected.'
  }
}
function Get-Registration {
  $key = $registry.OpenSubKey($keyPath)
  if (-not $key) { return 'missing' }
  try {
    if ($key.GetValue('') -ine $manifest -or $key.SubKeyCount -ne 0 -or $key.ValueCount -ne 1) { return 'conflict' }
    return 'owned'
  } finally { $key.Dispose() }
}
function Get-State {
  $registration = Get-Registration
  if ($registration -eq 'conflict') { return 'conflict' }
  if (Test-Path -LiteralPath $disabled -PathType Leaf) {
    if ($registration -eq 'owned') { return 'repair' }
    return 'disabled'
  }
  if ($registration -eq 'missing') { return 'missing' }
  try {
    $value = Get-Content -LiteralPath $manifest -Encoding UTF8 -Raw | ConvertFrom-Json
    if ($value.name -ceq $hostName -and $value.path -ieq $launcher -and $value.type -ceq 'stdio' -and
        @($value.allowed_origins).Count -eq 1 -and $value.allowed_origins[0] -ceq $origin -and
        ($source -or (Test-Path -LiteralPath $runtime -PathType Leaf)) -and (Test-Path -LiteralPath $launcher -PathType Leaf)) {
      return 'registered'
    }
  } catch { }
  return 'repair'
}
function Open-Directory {
  New-Item -ItemType Directory -Path $directory -Force | Out-Null
  Assert-OrdinaryPath $directory
}
function Enable-Bridge {
  if ((Get-Registration) -eq 'conflict') { return }
  if ($launcher -match '[%!^]') { throw 'The Chrome launcher path contains a command processor metacharacter.' }
  $files = @('bridge.mjs', 'relay.mjs', 'windows-pipe.mjs' | ForEach-Object { Join-Path $PSScriptRoot $_ })
  if ($source) {
    if (-not $BunPath -or -not [IO.Path]::IsPathRooted($BunPath)) { throw 'For source use, pass an absolute -BunPath to the installed desktop bun.exe.' }
    $developerRuntime = Get-Item -LiteralPath $BunPath
    $relay = Join-Path $PSScriptRoot 'relay.mjs'
    if ($developerRuntime.Name -ine 'bun.exe' -or $developerRuntime.PSIsContainer -or
        ($developerRuntime.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $developerRuntime.FullName -match '[^\x20-\x7e]|[%!"^]' -or $relay -match '[^\x20-\x7e]|[%!"^]') {
      throw 'Source mode requires ordinary bun.exe and relay paths representable in a Windows command file. Packaged mode uses relative paths.'
    }
  } else {
    $files += @($runtime, $launcher)
  }
  foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'The bundled Chrome bridge is incomplete.' }
  }
  Open-Directory
  if ($source) {
    @('@echo off', 'setlocal DisableDelayedExpansion', ('"{0}" --no-env-file "{1}"' -f $developerRuntime.FullName, $relay), 'exit /b %errorlevel%') |
      Set-Content -LiteralPath $launcher -Encoding ascii
  }
  $data = @{ name = $hostName; description = 'CodexBun shared tab bridge'; path = $launcher; type = 'stdio'; allowed_origins = @($origin) } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($manifest, $data, [Text.UTF8Encoding]::new($false))
  if ((Get-Registration) -eq 'conflict') { return }
  $key = $registry.CreateSubKey($keyPath)
  try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Dispose() }
  if (Test-Path -LiteralPath $disabled -PathType Leaf) { Remove-Item -LiteralPath $disabled }
}
function Remove-Bridge {
  if ((Get-Registration) -eq 'owned') { $registry.DeleteSubKey($keyPath, $false) }
  if (Test-Path -LiteralPath $manifest -PathType Leaf) { Remove-Item -LiteralPath $manifest }
  if ($source -and (Test-Path -LiteralPath $launcher -PathType Leaf)) { Remove-Item -LiteralPath $launcher }
}

foreach ($path in @($owner, $directory, $manifest, $disabled)) { Assert-OrdinaryPath $path }
if ($source) { Assert-OrdinaryPath $launcher }
switch ($Action) {
  'Enable' { Enable-Bridge }
  'Disable' {
    Open-Directory
    [IO.File]::WriteAllText($disabled, '')
    Remove-Bridge
  }
  'Uninstall' { Remove-Bridge; return }
}
[Console]::Write((Get-State))
