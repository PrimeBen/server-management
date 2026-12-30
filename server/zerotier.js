// ZeroTier (a virtual LAN) as a way to reach MX Bikes. The panel only reads the address: installing and joining
// need root, which the panel does not have, so the page shows the command for that.
const os = require('os');
const store = require('./store');

// The first byte of a ZeroTier adapter's MAC comes from the last byte of the network ID (node/MAC.hpp, firstOctetForNetwork).
const macStart = network => { const n = (parseInt(network.slice(-2), 16) & 0xfe) | 2; return (n === 0x52 ? 0x32 : n).toString(16).padStart(2, '0') + ':'; };
// '' while this machine has not joined a network or has not been authorised in it.
// In two networks the one saved on the page wins; without a match the first adapter does.
const ip = (nets = os.networkInterfaces(), network = store.get().zerotierNetwork) => {
  const found = Object.entries(nets).filter(([name]) => /^(zt|zerotier)/i.test(name))
    .flatMap(([, list]) => list).filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
  return ((network && found.find(a => a.mac?.toLowerCase().startsWith(macStart(network)))) || found[0])?.address || '';
};
const validNetwork = id => /^[0-9a-f]{16}$/.test(id); // it ends up in a command that is run as root

// where MX Bikes is reached; '' unless ZeroTier is picked and this machine is in the network
const picked = () => store.get().reachVia?.mxbikes === 'zerotier';
const address = () => picked() && ip() ? `${ip()}:${store.get().gamePort}` : '';

// For each rider's Windows PC: MX Bikes looks for servers under „Race“ → „Local“ on the adapter with the lowest metric,
// so ZeroTier gets 1 while the game runs, and Windows' own choice back afterwards. It runs as admin on someone else's
// PC: nothing from the panel or its settings goes into it. fltmc fails without admin rights.
const BAT_NAME = 'ZeroTier-Vorrang.bat';
const PS = [
  "Write-Host 'ZeroTier-Vorrang, Version 2'",
  "$i = @(Get-NetIPInterface -AddressFamily IPv4 | Where-Object InterfaceAlias -like 'ZeroTier*' | ForEach-Object ifIndex)",
  "if (-not $i) { Write-Host 'Kein ZeroTier gefunden. Ist ZeroTier installiert und verbunden?'; Read-Host 'Enter schliesst'; exit }",
  "function Low($n) { (Get-NetIPInterface -InterfaceIndex $n -AddressFamily IPv4).InterfaceMetric -eq 1 }",
  // ActiveStore first: a value left behind by a closed window should be gone after a reboot. Both stores if Windows does not take that.
  "function Up { foreach ($n in $i) { if (-not (Low $n)) {"
    + " Set-NetIPInterface -InterfaceIndex $n -AddressFamily IPv4 -InterfaceMetric 1 -PolicyStore ActiveStore -ErrorAction SilentlyContinue;"
    + " if (-not (Low $n)) { Set-NetIPInterface -InterfaceIndex $n -AddressFamily IPv4 -InterfaceMetric 1 -ErrorAction Stop };"
    + " if (-not (Low $n)) { throw 'Windows hat den Vorrang nicht uebernommen.' } } } }",
  // a second copy of this file may have put it back, or ZeroTier reconnected: set it again, and never end the wait because of it
  "function Keep { try { Up } catch {} }",
  "function Game { Get-Process mxbikes -ErrorAction SilentlyContinue }",
  "$bad = $false; if (Game) { Write-Host 'MX Bikes laeuft schon. Beende es, dann geht es hier von selbst weiter.'; while (Game) { Start-Sleep 2 } }",
  "try { Up; Write-Host 'OK: ZeroTier hat Vorrang. MX Bikes startet.'",
  "Write-Host 'Dieses Fenster offen lassen. Es geht nach dem Spiel von selbst zu. Mit dem X geschlossen bleibt der Vorrang an.'",
  "Get-NetIPInterface -AddressFamily IPv4 -ConnectionState Connected | Where-Object { $_.InterfaceMetric -le 1 -and $i -notcontains $_.ifIndex }"
    + " | ForEach-Object { Write-Host ('ACHTUNG: ' + $_.InterfaceAlias + ' hat auch Vorrang. Fehlt der Server unter Local, trenne das.') }",
  "explorer.exe 'steam://rungameid/655500'",
  // no time limit: Steam may have to log in or update first
  "$t = 0; while (-not (Game)) { Start-Sleep 2; Keep; $t++; if ($t -eq 30) { Write-Host 'MX Bikes ist noch nicht da. Starte es sonst selbst ueber Steam.' } }",
  "Write-Host 'MX Bikes laeuft. Der Vorrang bleibt, bis du das Spiel beendest.'",
  // 15 seconds gone, because the game can close and reopen while starting
  "$weg = 0; while ($weg -lt 3) { if (Game) { $weg = 0 } else { $weg++ }; Start-Sleep 5; Keep }"
    + " } catch { $bad = $true; Write-Host ('FEHLER: ' + $_) }"
    + " finally { foreach ($n in $i) { Set-NetIPInterface -InterfaceIndex $n -AutomaticMetric Enabled } }",
  "Write-Host 'Zurueckgestellt.'; if ($bad) { Read-Host 'Mach ein Foto davon. Enter schliesst' } else { Start-Sleep 5 }",
].join('; ');
// cmd /c with doubled quotes: "run as administrator" on the file itself breaks at an & in its path
const ELEVATE = "$q = [string][char]34; Start-Process -Verb RunAs -FilePath cmd.exe -ArgumentList ('/c ' + $q + $q + $env:ZTBAT + $q + $q)";
const bat = () => ['@echo off', 'rem MX Bikes beenden, dann diese Datei starten: der Server steht unter Race - Local.',
  'set "ZTBAT=%~f0"',
  `fltmc >nul 2>&1 || (powershell -NoProfile -Command "${ELEVATE}" || (echo Ohne Admin-Rechte geht es nicht. Datei neu starten und mit Ja bestaetigen. & pause) & exit /b)`,
  `powershell -NoProfile -Command "${PS}"`, ''].join('\r\n');

module.exports = { ip, validNetwork, picked, address, bat, BAT_NAME };
