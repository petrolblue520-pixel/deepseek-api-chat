Set-Location official-chat-demo
$t0 = Get-Date
node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts > ..\_shots\rebuild-paste-dist.log 2>&1
'### dist build EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date)-$t0).TotalSeconds,0) + 's' | Out-File ..\_shots\rebuild-paste.txt -Encoding ascii
$t1 = Get-Date
node build-single.mjs --out=..\DeepSeek-API-网页版-扫描件实验.html > ..\_shots\rebuild-paste-single.log 2>&1
'### single(experimental) EXIT=' + $LASTEXITCODE + '  ' + [math]::Round(((Get-Date)-$t1).TotalSeconds,0) + 's' | Out-File ..\_shots\rebuild-paste.txt -Append -Encoding ascii