<# : batch part (PowerShell sees this as a comment)
@echo off
setlocal
set "ACS_ARG=%~1"
set "ACS_OUT=%~2"
set "ACS_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ([IO.File]::ReadAllText($env:ACS_SELF))"
if not defined ACS_OUT pause
exit /b
#>
# Collects what an Assetto Corsa server needs (car data.acd, track data, skin names)
# from the local AC install into one small ZIP for the server panel. Models and textures stay out.
$ErrorActionPreference = 'Stop'

function Find-AC {
  $libs = @()
  try { $s = (Get-ItemProperty 'HKCU:\Software\Valve\Steam').SteamPath; if ($s) { $libs += ($s -replace '/', '\') } } catch {}
  foreach ($s in @($libs)) {
    $vdf = Join-Path $s 'steamapps\libraryfolders.vdf'
    if (Test-Path -LiteralPath $vdf) {
      foreach ($m in [regex]::Matches([IO.File]::ReadAllText($vdf), '"path"\s+"([^"]+)"')) { $libs += ($m.Groups[1].Value -replace '\\\\', '\') }
    }
  }
  $libs += "${env:ProgramFiles(x86)}\Steam"
  foreach ($l in $libs) {
    if (-not (Test-Path -LiteralPath $l)) { continue } # a library on a drive that is not plugged in
    $p = Join-Path $l 'steamapps\common\assettocorsa'
    if (Test-Path -LiteralPath (Join-Path $p 'content\cars')) { return $p }
  }
  return $null
}

Write-Host ''
Write-Host 'Assetto Corsa: Autos und Strecken fuer den Server einsammeln' -ForegroundColor Yellow
Write-Host ''
$ac = if ($env:ACS_ARG) { $env:ACS_ARG } else { Find-AC }
while (-not $ac -or -not (Test-Path -LiteralPath (Join-Path $ac 'content\cars'))) {
  Write-Host 'Assetto Corsa wurde nicht gefunden.'
  $ac = (Read-Host 'Bitte den Assetto-Corsa-Ordner einfuegen (der mit "content" darin)').Trim('"', ' ')
}
Write-Host "Gefunden: $ac"

$out = if ($env:ACS_OUT) { $env:ACS_OUT } else { Join-Path ([Environment]::GetFolderPath('Desktop')) 'ac-server-inhalt.zip' }
if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Force }
$skip = '.kn5','.dds','.png','.jpg','.jpeg','.bank','.wav','.ogg','.mp4','.bmp','.tga','.psd','.ksanim','.fbx','.knh','.gif','.webm','.zip','.7z','.rar','.exe','.dll','.pdf','.backup','.pdn'
$cars = (Get-ChildItem -LiteralPath (Join-Path $ac 'content\cars') -Directory).Count
$tracks = (Get-ChildItem -LiteralPath (Join-Path $ac 'content\tracks') -Directory -ErrorAction SilentlyContinue).Count
Write-Host "Packe $cars Autos und $tracks Strecken (ohne Grafik und Sound) ..."
$dirs = @('content\cars')
if (Test-Path -LiteralPath (Join-Path $ac 'content\tracks')) { $dirs += 'content\tracks' }
# Explicit file list instead of tar --exclude: Windows tar.exe crashes (access violation) on some non-ASCII
# file names (e.g. "ext_config - Kopie.ini" in Korean), and the server cannot use such files anyway.
$root = (Resolve-Path -LiteralPath $ac).Path.TrimEnd('\')
$list = New-Object System.Collections.Generic.List[string]
$odd = 0
foreach ($d in $dirs) {
  foreach ($i in (Get-ChildItem -LiteralPath (Join-Path $root $d) -Recurse -Force)) {
    if (-not $i.PSIsContainer -and $skip -contains $i.Extension.ToLower()) { continue }
    $rel = $i.FullName.Substring($root.Length + 1) -replace '\\', '/'
    if ($rel -notmatch '^[\x20-\x7E]+$') { $odd++; continue }
    $list.Add($rel)
  }
}
$lf = Join-Path $env:TEMP 'ac-server-inhalt-liste.txt'
[IO.File]::WriteAllLines($lf, $list, (New-Object System.Text.UTF8Encoding($false)))
if ($odd) { Write-Host "$odd Dateien mit Sonderzeichen im Namen uebersprungen (der Server braucht sie nicht)." }
& "$env:SystemRoot\System32\tar.exe" -a -n -cf $out -C $root -T $lf
Remove-Item -LiteralPath $lf -Force -ErrorAction SilentlyContinue
if ($LASTEXITCODE -eq 1 -and (Test-Path -LiteralPath $out)) { Write-Host "tar hat Warnungen gemeldet (Code 1). Die ZIP ist erstellt, einzelne Dateien fehlen eventuell." -ForegroundColor Yellow }
elseif ($LASTEXITCODE -ne 0) { throw "tar ist fehlgeschlagen (Code $LASTEXITCODE)" }

$mb = [math]::Round((Get-Item -LiteralPath $out).Length / 1MB, 1)
Write-Host ''
Write-Host "Fertig: $out ($mb MB)" -ForegroundColor Green
Write-Host 'Jetzt im Panel unter Assetto Corsa > Autos & Strecken diese Datei hochladen.'
if (-not $env:ACS_OUT) { Start-Process explorer.exe "/select,`"$out`"" }
