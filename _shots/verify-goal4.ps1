$ErrorActionPreference = 'Continue'
$log = '_shots/verify-goal4.txt'
'GOAL4 SWEEP START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding utf8
$probes = @(
  @{ f = 'katex-overlap-check';  n = 'obj1 LaTeX overlap' },
  @{ f = 'math-scroll-check';    n = 'obj4 per-line scrollbar' },
  @{ f = 'school-vision-e2e';    n = 'obj2 send photo to school' },
  @{ f = 'vision-policy-e2e';    n = 'obj2 capability gate' },
  @{ f = 'vision-settings-e2e';  n = 'obj2 capability switch' },
  @{ f = 'attachment-viewer-e2e'; n = 'obj3 built-in viewer' },
  @{ f = 'document-extract-e2e'; n = 'regression guard' }
)
foreach ($p in $probes) {
  $t0 = Get-Date
  $out = & node ('_shots/' + $p.f + '.mjs') 2>&1 | Out-String
  $code = $LASTEXITCODE
  $secs = [math]::Round(((Get-Date) - $t0).TotalSeconds, 0)
  ('### ' + $p.f + '  [' + $p.n + ']  EXIT=' + $code + '  ' + $secs + 's') | Out-File $log -Append -Encoding utf8
  $tail = ($out -split "`r?`n" | Where-Object { $_ -match 'FAIL|EXIT|ok=|passed|全部通过|consoleErrors' } | Select-Object -Last 4) -join ' | '
  ('    ' + $tail) | Out-File $log -Append -Encoding utf8
}
'GOAL4 SWEEP DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8