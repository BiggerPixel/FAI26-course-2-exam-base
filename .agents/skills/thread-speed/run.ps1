# Runs analyze.mjs with T3 Code's own built-in runtime (the app runs as Node),
# so nothing extra needs to be installed. Falls back to `node` 22.5 or newer.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'analyze.mjs'
$runtime = $null

# 1. The t3 command that T3 Code writes names the app's executable.
$cli = if ($env:T3CODE_CLI_PATH) { $env:T3CODE_CLI_PATH } else { Join-Path $HOME '.t3\bin\t3' }
foreach ($f in @($cli, "$cli.cmd", "$cli.ps1", "$cli.bat")) {
  if (-not $runtime -and (Test-Path -LiteralPath $f -PathType Leaf)) {
    $m = Select-String -LiteralPath $f -Pattern '([A-Za-z]:\\[^"'']*?\.exe)' | Select-Object -First 1
    if ($m) {
      $exe = $m.Matches[0].Groups[1].Value
      if (Test-Path -LiteralPath $exe) { $runtime = $exe }
    }
  }
}

# 2. The usual install folders.
if (-not $runtime) {
  $roots = @("$env:LOCALAPPDATA\Programs", $env:ProgramFiles) | Where-Object { $_ -and (Test-Path $_) }
  $hit = Get-ChildItem -Path $roots -Filter 'T3 Code*.exe' -Recurse -Depth 2 -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($hit) { $runtime = $hit.FullName }
}

# 3. Node, if it is installed.
if (-not $runtime) {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) { $runtime = $node.Source }
}

if (-not $runtime) {
  [Console]::Error.WriteLine("thread-speed: could not find T3 Code's runtime or Node. Open T3 Code once, then try again.")
  exit 127
}

$env:ELECTRON_RUN_AS_NODE = '1'
& $runtime --no-warnings $script @args
exit $LASTEXITCODE
