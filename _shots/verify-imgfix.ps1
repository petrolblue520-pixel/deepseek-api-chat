$ErrorActionPreference = 'Continue'
$log = '_shots/verify-imgfix.txt'
'IMGFIX SWEEP START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding utf8
$probes = @(
  @{ f = 'attachment-viewer-e2e';   n = 'viewer 250' },
  @{ f = 'document-extract-e2e';    n = 'doc extract' },
  @{ f = 'school-vision-e2e';       n = 'photo to school' },
  @{ f = 'vision-policy-e2e';       n = 'capability gate' },
  @{ f = 'vision-settings-e2e';     n = 'capability switch' },
  @{ f = 'katex-overlap-check';     n = 'latex overlap' },
  @{ f = 'math-scroll-check';       n = 'scrollbar' }
)
foreach ($p in $probes) {
  $t0 = Get-Date
  $out = & node ('_shots/' + $p.f + '.mjs') 2>&1 | Out-String
  $code = $LASTEXITCODE
  ('### ' + $p.f + '  [' + $p.n + ']  EXIT=' + $code + '  ' + [math]::Round(((Get-Date) - $t0).TotalSeconds,0) + 's') | Out-File $log -Append -Encoding utf8
}
$t0 = Get-Date
$out = & node _shots/gesture-check.mjs --dist=official-chat-demo/dist --allow-dist 2>&1 | Out-String
('### gesture-check (with --dist)  EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date) - $t0).TotalSeconds,0) + 's') | Out-File $log -Append -Encoding utf8
'IMGFIX SWEEP DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8