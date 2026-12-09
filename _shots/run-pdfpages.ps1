$log = '_shots/pdfpages-run.txt'
'PDFPAGES RUN START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding ascii
$c0 = & node _shots/pdf-pages-e2e.mjs --check=1 2>&1 | Out-String
('### selfcheck  EXIT=' + $LASTEXITCODE) | Out-File $log -Append -Encoding ascii
$c0 | Out-File ($log + '.check.log') -Encoding utf8
$t0 = Get-Date
$o = & node _shots/pdf-pages-e2e.mjs 2>&1 | Out-String
('### file:// single  EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date) - $t0).TotalSeconds,0) + 's') | Out-File $log -Append -Encoding ascii
$o | Out-File ($log + '.single.log') -Encoding utf8
$t1 = Get-Date
$o2 = & node _shots/pdf-pages-e2e.mjs --form=dist 2>&1 | Out-String
('### dist form  EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date) - $t1).TotalSeconds,0) + 's') | Out-File $log -Append -Encoding ascii
$o2 | Out-File ($log + '.dist.log') -Encoding utf8
'PDFPAGES RUN DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding ascii