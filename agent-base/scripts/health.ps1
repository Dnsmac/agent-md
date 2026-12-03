$ErrorActionPreference = 'Stop'
node "$PSScriptRoot\health.mjs" @args
exit $LASTEXITCODE
