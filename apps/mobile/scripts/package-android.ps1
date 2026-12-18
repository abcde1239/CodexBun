$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot '../../../scripts/package-release.mjs') android
exit $LASTEXITCODE
