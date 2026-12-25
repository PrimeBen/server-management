// ZeroTier (a virtual LAN) as a way to reach MX Bikes. The panel only reads the address: installing and joining
// need root, which the panel does not have, so the page shows the command for that.
const os = require('os');
const store = require('./store');

// shortcut: the first ZeroTier adapter wins; match the network ID if a server is ever in two networks.
// '' while this machine has not joined a network or has not been authorised in it
const ip = (nets = os.networkInterfaces()) => Object.entries(nets).filter(([name]) => /^(zt|zerotier)/i.test(name))
  .flatMap(([, list]) => list).find(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))?.address || '';
const validNetwork = id => /^[0-9a-f]{16}$/.test(id); // it ends up in a command that is run as root

// where MX Bikes is reached; '' unless ZeroTier is picked and this machine is in the network
const picked = () => store.get().reachVia?.mxbikes === 'zerotier';
const address = () => picked() && ip() ? `${ip()}:${store.get().gamePort}` : '';

// For each rider's Windows PC: MX Bikes looks for servers under „Race“ → „Local“ on the adapter with the lowest metric,
// so ZeroTier gets 1 while the game runs, and Windows' own choice back afterwards. It runs as admin on someone else's
// PC: nothing from the panel or its settings goes into it. fltmc fails without admin rights.
const BAT_NAME = 'ZeroTier-Vorrang.bat';
const PS = [
  "$i = @(Get-NetIPInterface -AddressFamily IPv4 | Where-Object InterfaceAlias -like 'ZeroTier*' | ForEach-Object ifIndex)",
  "if (-not $i) { Write-Host 'Kein ZeroTier gefunden. Ist ZeroTier installiert und verbunden?'; Start-Sleep 10; exit }",
  "try { $i | ForEach-Object { Set-NetIPInterface -InterfaceIndex $_ -InterfaceMetric 1 }",
].join('; ') + '; ' + [
  "Write-Host 'ZeroTier hat Vorrang. MX Bikes startet. Dieses Fenster offen lassen.'",
  "explorer.exe 'steam://rungameid/655500'",
  "$n = 0; while (-not (Get-Process mxbikes -ErrorAction SilentlyContinue) -and $n -lt 180) { Start-Sleep 1; $n++ }",
  "Get-Process mxbikes -ErrorAction SilentlyContinue | Wait-Process } finally { $i | ForEach-Object { Set-NetIPInterface -InterfaceIndex $_ -AutomaticMetric Enabled } }",
  "Write-Host 'Zurueckgestellt.'; Start-Sleep 5",
].join('; ');
const bat = () => ['@echo off', 'rem MX Bikes beenden, dann diese Datei starten: der Server steht unter Race - Local.',
  'set "ZTBAT=%~f0"',
  'fltmc >nul 2>&1 || (powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath $env:ZTBAT" & exit /b)',
  `powershell -NoProfile -Command "${PS}"`, ''].join('\r\n');

module.exports = { ip, validNetwork, picked, address, bat, BAT_NAME };
