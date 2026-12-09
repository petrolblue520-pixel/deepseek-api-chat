$log = '_shots/verify-fence.txt'
'FENCE SWEEP START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding ascii
$dl = Join-Path $env:USERPROFILE 'Downloads'
$dl2 = 'D:/' + [char]0x4E0B + [char]0x8F7D
function CountLitter { param($dir) if (-not (Test-Path $dir)) { return -1 }; @(Get-ChildItem $dir -Filter ('*' + [char]0x5B63 + [char]0x5EA6 + '*') -File -ErrorAction SilentlyContinue).Count }
('litter before (D:/' + [char]0x4E0B + [char]0x8F7D + ') = ' + (CountLitter $dl2)) | Out-File $log -Append -Encoding ascii
$probes = @('attachment-viewer-e2e','document-extract-e2e','school-vision-e2e','vision-policy-e2e','vision-settings-e2e','image-status-e2e','katex-overlap-check','math-scroll-check')
foreach ($p in $probes) {
  $t0 = Get-Date
  $out = & node ('_shots/' + $p + '.mjs') 2>&1 | Out-String
  ('### ' + $p + '  EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date) - $t0).TotalSeconds,0) + 's') | Out-File $log -Append -Encoding ascii
}
$t0 = Get-Date
$o2 = & node _shots/gesture-check.mjs --dist=official-chat-demo/dist --allow-dist 2>&1 | Out-String
('### gesture-check  EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date) - $t0).TotalSeconds,0) + 's') | Out-File $log -Append -Encoding ascii
('litter after  = ' + (CountLitter $dl2)) | Out-File $log -Append -Encoding ascii
$sink = Join-Path '_shots' '_download-sink'
('sink caught   = ' + @(Get-ChildItem $sink -File -ErrorAction SilentlyContinue).Count) | Out-File $log -Append -Encoding ascii
'FENCE SWEEP DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding ascii