// Runs the PowerShell parts of ZeroTier-Vorrang.bat with fake commands: no admin rights, no network change, no game.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { bat } = require('../server/zerotier');

const win = { skip: process.platform !== 'win32' };
const lines = bat().split('\r\n');
// set: what Windows does with "metric 1"; seen: from-to seconds in which the game runs; at: something that happens at a second
const run = ({ set = '$global:m = 1', seen = '@(0, 1), @(1, 2)', at = '', other = 25 }) => {
  const ps = lines.find(l => l.startsWith('powershell')).match(/-Command "(.*)"$/)[1];
  const fakes = `$global:m = 35; $global:clock = 0; $global:seen = @(${seen});
    function Get-NetIPInterface { param($InterfaceIndex, $AddressFamily, $ConnectionState)
      if ($InterfaceIndex -ne 9) { [pscustomobject]@{ InterfaceAlias = 'ZeroTier One [x]'; ifIndex = 7; InterfaceMetric = $global:m } }
      if (-not $InterfaceIndex) { [pscustomobject]@{ InterfaceAlias = 'Radmin VPN'; ifIndex = 9; InterfaceMetric = ${other} } } }
    function Set-NetIPInterface { [CmdletBinding()] param($InterfaceIndex, $AddressFamily, $InterfaceMetric, $PolicyStore, $AutomaticMetric)
      if ($AutomaticMetric) { $global:m = 35; Write-Host "RESET $global:clock" } else { ${set} } }
    function Get-Process { if ($global:seen | Where-Object { $global:clock -ge $_[0] -and $global:clock -lt $_[1] }) { 'mxbikes' } }
    function Start-Sleep($s) { $global:clock += $s; ${at} }
    function Read-Host { Write-Host 'WAITS' }
    function explorer.exe { Write-Host 'GAME' }
    `;
  return spawnSync('powershell', ['-NoProfile', '-Command', '-'], { input: `${fakes}\n${ps}\n`, encoding: 'utf8', timeout: 20000 }).stdout;
};

test('ZeroTier-Vorrang.bat: slow Steam and a game that reopens keep the priority', win, () => {
  // the game appears after 300 s, is gone from 312 to 318 and ends at 400
  const ok = run({ seen: '@(300, 312), @(318, 400)' });
  assert.match(ok, /OK: ZeroTier hat Vorrang[^]*GAME[^]*noch nicht da[^]*MX Bikes laeuft[^]*RESET 415/);
  assert.strictEqual(ok.match(/RESET/g).length, 1);
  assert.doesNotMatch(ok, /ACHTUNG|FEHLER|WAITS/);
  assert.match(run({ seen: ',@(4, 20)', other: 1 }), /ACHTUNG: Radmin VPN/);
});

test('ZeroTier-Vorrang.bat: a game that is already running has to end first', win, () => {
  assert.match(run({ seen: '@(0, 30), @(60, 90)' }), /laeuft schon[^]*OK: ZeroTier[^]*GAME[^]*MX Bikes laeuft\.[^]*RESET 1\d\d/);
});

test('ZeroTier-Vorrang.bat: a priority put back by a second copy is set again', win, () => {
  const out = run({ seen: ',@(4, 60)', at: "if ($global:clock -eq 14) { $global:m = 35 }; if ($global:clock -eq 34) { Write-Host \"METRIC $global:m\" }" });
  assert.match(out, /METRIC 1/);
});

test('ZeroTier-Vorrang.bat: failures are shown, and Windows refusing ActiveStore is not one', win, () => {
  const refused = run({ set: "if ($PolicyStore) { return }; throw 'Zugriff verweigert'" });
  assert.match(refused, /FEHLER: Zugriff verweigert[^]*RESET[^]*WAITS/); // put back before it waits: the window may be closed then
  assert.doesNotMatch(refused, /GAME/);
  assert.match(run({ set: '' }), /FEHLER: Windows hat den Vorrang nicht/);
  assert.match(run({ set: 'if (-not $PolicyStore) { $global:m = 1 }', seen: ',@(4, 20)' }), /OK: ZeroTier/);
});

test('ZeroTier-Vorrang.bat: the admin start works from any folder', win, t => {
  assert.ok(lines.every(l => l.length < 8000 && /^[\x20-\x7e]*$/.test(l))); // cmd: 8191 characters a line, no umlauts
  const base = require('./tmp')('zt-bat-');
  for (const name of ['a & b', "it's (1)", 'x^y! 50%']) {
    const dir = path.join(base, name), file = path.join(dir, 'ZeroTier-Vorrang (1).bat'), mark = path.join(dir, 'ran');
    fs.mkdirSync(dir);
    // the real elevation line, only without the admin question; the second start leaves a mark
    fs.writeFileSync(file, ['@echo off', 'if defined ZTTEST2 (echo x> "%~dp0ran" & exit /b)', 'set ZTTEST2=1', lines[2],
      lines[3].replace('fltmc', 'cmd /c exit 1').replace('-Verb RunAs', '-Wait -WindowStyle Hidden')].join('\r\n'));
    spawnSync('cmd.exe', ['/d', '/s', '/c', `""${file}""`], { windowsVerbatimArguments: true, stdio: 'ignore', timeout: 30000 });
    assert.ok(fs.existsSync(mark), name);
  }
});
