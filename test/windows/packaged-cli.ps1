# Spike S2: does package-lab.cmd show output and pass exit status on Windows? Run from the unzipped app folder's parent.
param([string]$App, [string]$Kit)
$cmd = Join-Path $App 'package-lab.cmd'
function T($name, $argsList, $wantExit) {
  $out = & $cmd @argsList 2>&1 | Out-String
  $code = $LASTEXITCODE
  $ok = ($code -eq $wantExit) -and ($out.Trim().Length -gt 0)
  "{0} | exit {1} (want {2}) | output {3} chars | {4}" -f $name, $code, $wantExit, $out.Length, ($(if ($ok) {'PASS'} else {'FAIL'}))
  ($out -split "`n" | Select-Object -Last 3) -join ' / '
}
T 'ps --version' @('--version') 0
T 'ps analyze ok' @('analyze', (Join-Path $Kit '01-works.zip')) 0
T 'ps analyze strict' @('analyze', (Join-Path $Kit '02-blank-page.zip'), '--strict') 1
T 'ps analyze missing' @('analyze', 'C:\nope.zip') 2
T 'ps run' @('run', (Join-Path $Kit '01-works.zip'), '--wait', '5') 0
# cmd.exe route
$o = cmd /v:on /c "`"$cmd`" --version & echo CMDEXIT=!ERRORLEVEL!" 2>&1 | Out-String
"cmd --version | $($o.Trim() -replace "`r?`n",' / ') | $(if ($o -match 'CMDEXIT=0' -and $o -match '\d+\.\d+\.\d+') {'PASS'} else {'FAIL'})"
$o = cmd /v:on /c "`"$cmd`" analyze `"$(Join-Path $Kit '02-blank-page.zip')`" --strict >NUL & echo CMDEXIT=!ERRORLEVEL!" 2>&1 | Out-String
"cmd analyze strict | $($o.Trim() -replace "`r?`n",' / ') | $(if ($o -match 'CMDEXIT=1') {'PASS'} else {'FAIL'})"
