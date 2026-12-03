$ErrorActionPreference = 'Stop'
node "$PSScriptRoot\verify-readonly.mjs" @args
exit $LASTEXITCODE
