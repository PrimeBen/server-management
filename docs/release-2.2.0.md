# Server Management 2.2.0

Diese Version bringt den Umzug von Exaroton und einen Dateimanager für Minecraft.

## Neu

- Minecraft: Seite „Dateien“ wie bei Exaroton: durch den Serverordner klicken, Dateien herunterladen, hochladen, löschen, Ordner anlegen.
- Minecraft: Import von einem Exaroton-Server aus einer ZIP: Welt, Config-Dateien der Mods, `server.properties` (mit Resource-Pack), Whitelist, Banliste und Icon. Die Welt wird vorher als Backup gesichert. Siehe [exaroton-import.md](exaroton-import.md).
- Panel: Passwort bei jedem Öffnen verlangen (Zahnrad → Anmeldungen), ausgeschaltet als Standard.
- Panel: Zahnrad → „Logs herunterladen (.txt)“ mit der Konsole von Panel und Spielen. Passwörter, Schlüssel und Webhook-URLs sind geschwärzt, Spielernamen und IPs nicht.
- MX Bikes: `Beitreten.bat` für Freunde (Steam-Startoption `-directconnect` mit der IP des playit-Tunnels), Knopf „Admin“ auf der Seite „Live“, Hinweis zum Admin-Passwort, und das Panel prüft am Live-Timing, ob „Session starten“ wirklich wirkt.

## Besser

- Assetto Corsa: Das Panel prüft vor dem Start, ob die Ports frei sind, und nennt sonst den belegten Port.

## Behoben

- playit.gg: MX Bikes legt seinen Tunnel wieder an, wenn playit eine Beschreibung verlangt (`TunnelTypeRequiresDescription`). Nicht gegen playit selbst getestet.

## Installation

Bestehende Installation: im Panel unten rechts auf das Zahnrad, unter „Updates“ auf „Nach Updates suchen“ und „Jetzt aktualisieren“. Laufende Spielserver gehen dabei aus. Von Hand: `git pull`, dann `sudo bash install.sh`. Einstellungen, Spiele und Welten bleiben in `data/` erhalten.

Alle Änderungen stehen in [CHANGELOG.md](../CHANGELOG.md).
