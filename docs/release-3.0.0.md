# Server Management 3.0.0

Viel schneller, neues Aussehen und mehr Einstellungen für MX Bikes.

## Neu

- MX Bikes: Unter „Server“ → „Mehr Einstellungen: Sessions“ gibt es Quick Race, Qualifikationstraining, Sighting Lap und die Zeiten für Vorqualifikation und Warm-up.
- MX Bikes: Dazu Extrarunden, begrenzte Reifensätze und die Wartezeit nach einem Sturz.
- Neues Aussehen: Gelb als Akzent, Einstellungen als Karte, ruhigere Listen.

## Schneller

Gemessen auf einem Windows-PC mit erfundenen Daten und nachgemachtem Internet:

| Was | Vorher | Jetzt |
|---|---|---|
| Sechs oder mehr Panel-Tabs offen | lud nicht fertig | wie mit einem Tab |
| Minecraft: 150 Mods aktualisieren | 142 s | 17 s |
| Minecraft: 50 Mods hochladen | 35 s | 2,5 s |
| Minecraft: Backup einer Welt mit 1 GB | 19 s | 3 s |
| Minecraft: diese Welt wiederherstellen | 25 s | 6,5 s |
| Assetto Corsa: Paket mit 1,7 GB (ZIP) | 7 bis 12 s | 4 bis 7 s |
| Panel über eine langsame Leitung öffnen | 0,6 s | 0,4 s |

Außerdem zeigt „Mods finden“ die gespeicherte Liste sofort, und die Minecraft-Mods-Seite sucht erst nach dem Anzeigen nach Updates.

## Behoben

- MX Bikes: Wind und Spurrillen wieder auf „Standard“ gestellt schrieb eine leere Zeile in die Konfiguration.
- ZeroTier: Die Warnung blieb ohne Internet stehen, obwohl die Verbindung wieder da war.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus.

## Hinweise

- Neue Minecraft-Backups heißen `.tar.zst`, alte `.tar.gz` lassen sich weiter wiederherstellen. Kann der Rechner das neue Format nicht, schreibt das Panel wie bisher `.tar.gz`. Eine ältere Panel-Version zeigt `.tar.zst`-Backups nicht an.
- Versteckte Tabs trennen sich nach 3 Sekunden und holen beim Zurückkommen den Stand nach. Sechs gleichzeitig sichtbare Fenster bleiben die Grenze.
- „Mods finden“: Neue Mods erscheinen erst beim nächsten Laden der Seite.
- Die neuen MX-Bikes-Einstellungen stammen aus der Anleitung im PiBoSo-Forum und sind im Spiel noch nicht ausprobiert.
- Geprüft nur unter Windows mit Nachbauten. Ubuntu, echte Spielserver, playit, ZeroTier und Modrinth sind nicht getestet.
