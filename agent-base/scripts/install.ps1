# 薄包装：真正的逻辑在 install.mjs
$ErrorActionPreference = 'Stop'
node "$PSScriptRoot\install.mjs" install @args
exit $LASTEXITCODE
