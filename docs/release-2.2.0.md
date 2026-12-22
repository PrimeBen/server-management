# Server Management 2.2.0

Diese Version bringt den Umzug von Exaroton, einen Dateimanager für Minecraft, Backups für alle drei Spiele, einen ausgebauten Discord-Bot und Temperaturen in der Auslastung.

## Neu

- Minecraft: Seite „Dateien“ wie bei Exaroton: durch den Serverordner klicken, Dateien herunterladen, hochladen, löschen, Ordner anlegen.
- Minecraft: Import von einem Exaroton-Server aus einer ZIP: Welt, Config-Dateien der Mods, `server.properties` (mit Resource-Pack), Whitelist, Banliste und Icon. Die Welt wird vorher als Backup gesichert. Siehe [exaroton-import.md](exaroton-import.md).
- Panel: Passwort bei jedem Öffnen verlangen (Zahnrad → Anmeldungen), ausgeschaltet als Standard.
- Panel: Zahnrad → „Logs herunterladen (.txt)“ mit der Konsole von Panel und Spielen. Passwörter, Schlüssel und Webhook-URLs sind geschwärzt, Spielernamen und IPs nicht.
- MX Bikes: `Beitreten.bat` für Freunde (Steam-Startoption `-directconnect` mit der IP des playit-Tunnels), Knopf „Admin“ auf der Seite „Live“, Hinweis zum Admin-Passwort, und das Panel prüft am Live-Timing, ob „Session starten“ wirklich wirkt.

- Backups der Konfiguration für MX Bikes (`dedicated.ini`, Profile) und Assetto Corsa (Ordner `cfg`): täglich ab 4 Uhr, wenn sich etwas geändert hat, die letzten 10 bleiben. Herunterladen, Wiederherstellen (nur bei gestopptem Server, mit Sicherung vorher) und Löschen im Panel.
- Discord-Bot: `/backup anlegen` und `/backup liste`, `/gratis`, `/panel status`, `/<spiel> adresse`, `/minecraft backup`, `/minecraft whitelist`, `/mxbikes session|kick|nachricht`, `/assetto runden`. Dazu eine stündliche Übersicht, „Panel aus“, Befehlskanäle und ein Kanal für kostenlose Spiele von Epic und Steam.
- Discord-Bot: eigener Ergebnis-Kanal für Backup-Meldungen (mit geschwärzter Konfiguration als Anhang) und das Ergebnis jeder MX-Bikes-Session.
- Assetto Corsa: Rundenzeiten aus der Konsole (Bestzeit je Fahrer, letzte Runden).
- Temperaturen in der Auslastung: CPU, RAM, Platten, Mainboard, GPU. Unter Windows über LibreHardwareMonitor oder OpenHardwareMonitor, wenn es läuft, sonst nur NVIDIA.
- Optional gegen Ping unter Last: `sudo GAME_PRIORITY=1 bash install.sh` setzt `Nice=-5` für Panel und Spielserver.

## Besser

- Assetto Corsa: Das Panel prüft vor dem Start, ob die Ports frei sind, und nennt sonst den belegten Port.

## Behoben

- playit.gg: MX Bikes legt seinen Tunnel wieder an, wenn playit eine Beschreibung verlangt (`TunnelTypeRequiresDescription`). Nicht gegen playit selbst getestet.

- Assetto Corsa: Spiel und HTTP laufen bei playit in einem Tunnel mit zwei Ports, damit der Content-Manager-Link auf eine IP passt.
- Discord-Bot: kein Absturz mehr durch Gateway-Fehler, langsame Befehle werden rechtzeitig bestätigt, kein Endlos-Anmelden mit ungültigem Token.

## Installation

Bestehende Installation: im Panel unten rechts auf das Zahnrad, unter „Updates“ auf „Nach Updates suchen“ und „Jetzt aktualisieren“. Laufende Spielserver gehen dabei aus. Von Hand: `git pull`, dann `sudo bash install.sh`. Einstellungen, Spiele und Welten bleiben in `data/` erhalten.

Alle Änderungen stehen in [CHANGELOG.md](../CHANGELOG.md).
