$ErrorActionPreference = 'Stop'
node "$PSScriptRoot\install.mjs" uninstall @args
exit $LASTEXITCODE
