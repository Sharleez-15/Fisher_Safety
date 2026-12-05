# Runs the project's own Firebase CLI with its sign-in, cache and temp files on D: (not C:).
$box = 'D:\New AI bot'
$env:XDG_CONFIG_HOME = Join-Path $box 'firebase-config'
$env:TEMP = Join-Path $box 'tmp'; $env:TMP = $env:TEMP
$env:npm_config_cache = Join-Path $box 'npm-cache'
& (Join-Path $PSScriptRoot '..\node_modules\.bin\firebase.cmd') @args
