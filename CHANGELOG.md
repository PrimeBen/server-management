# Änderungen

Hier steht, was sich in welcher Version geändert hat. Die neueste steht oben.

## 2.1.0 (noch nicht veröffentlicht)

### Neu

- Minecraft: Die Version lässt sich schon vor der Installation wählen, auch Snapshots. „Alles einrichten“ nimmt die gewählte Version.
- Minecraft: Neue Seite „Mods“ mit Update-Erkennung („Nach Updates suchen“, „Alle aktualisieren“). Eigene Mods lädst du als `.jar` oder als ZIP hoch.
- Minecraft: Neue Seite „Welt & Regeln“ mit Spielregeln, Datapacks und Server-Einstellungen (siehe [docs/minecraft-einstellungen.md](docs/minecraft-einstellungen.md)).
- playit.gg: Eigene Tunnel anlegen und löschen, z. B. für Dynmap. Dazu die Wahl des Standorts für neue Tunnel und ein Ping mit Schwankung und Verlusten.
- „Verbindung prüfen“ gibt ein Urteil in einem Satz aus.
- MX Bikes: Standardstrecken des Spiels stehen bereit, auch wenn der Spielordner sie nicht liefert (Ersatzliste). Bikes sind nach Klasse sortiert.
- Aufgabenliste: Erledigte Aufgaben blendest du mit dem x aus.
- Laufende Server: CPU- und RAM-Verbrauch des Spiels in der Seitenleiste ([docs/laufzeit.md](docs/laufzeit.md)).
- Discord-Bot, vorbereitet und ausgeschaltet. Ohne `MXB_DISCORD_BOT=1` lädt das Panel ihn nicht ([docs/discord-bot.md](docs/discord-bot.md)).
- `uninstall.sh` entfernt den Dienst. Firewall-Regeln und Netzwerk-Einstellungen nur nach Rückfrage, `data/` nie.
- `CHANGELOG.md`, `SECURITY.md` und neue Seiten unter `docs/` (Spiele, Benachrichtigungen, App aufs Handy).

### Verbessert

- Laufende Spielserver bekommen mehr Luft: Entpacken, Installieren und Backups laufen mit niedriger Priorität, Minecraft startet mit abgestimmten Java-Flags, Wine und AssettoServer mit eigenen Einstellungen. Dazu kommen Netzwerk-Einstellungen für Spielverkehr (abschaltbar mit `TUNE_NETWORK=0`).
- Live-Verbindung des Panels ohne Verzögerung durch Nagle.
- `install.sh`: Ein erneuter Lauf behält den bisherigen Panel-Port. `PANEL_PORT` muss eine Zahl sein.
- Panel-Update: Es nutzt „merge“ statt „pull“ und funktioniert damit auch mit losgelöstem HEAD. Fehlermeldungen zeigen die echte Git-Zeile.
- Die Minecraft-Einstellungen zeigen vor der Installation einen Hinweis statt einer leeren Seite.
- Die Versionswahl bricht bei der Snapshot-Checkbox nicht mehr um. Die Seitenleiste scrollt nicht mehr quer.
- Das PC-Programm für Assetto Corsa nennt seine Größe ehrlich und nutzt eine Dateiliste statt `tar --exclude`.
- Das Server-Formular von MX Bikes schickt nur geänderte Felder. „Auf dem Server“ behält eine ungespeicherte Auswahl, wenn sich die Seite im Hintergrund aktualisiert.

### Behoben

- Welt & Regeln: Speichern schreibt nichts, wenn eine Regel abgelehnt wird. Regeln sind bei gestopptem Server ausgegraut.
- Ein unterbrochener Austausch der Spieldateien (`game-alt`, `game-neu`) wird beim nächsten Start abgeschlossen.
- Mods: Eine beschädigte `mods.json` (leer, Text, Liste) bricht die Mod-Liste nicht mehr. „Alle aktualisieren“ bringt zwischenzeitlich entfernte Mods nicht zurück.
- ZIP mit mehreren Strecken: Nur Spieler-Versionen mit Server-Gegenstück werden ausgelassen. Dateien mit `._` am Anfang werden ignoriert.
- Live-Timing: Kaputte Pakete erzeugen keine Fahrer ohne Namen oder mit `NaN` mehr. Doppelte Schlüssel in der `ini` werden richtig behandelt.
- `install.sh` bricht nicht mehr ab, wenn der Panel-Ordner ein `%` enthält, kein Terminal da ist oder `hostname` fehlschlägt.
- Die Seite „Welt & Regeln“ ließ sich nicht per Adresse öffnen. Ihre Karten brechen nicht mehr mitten im Wort um.
- Die Seite für die Bot-Einstellungen fragt nur noch bei eingeschaltetem Schalter. Ein leeres Seitensymbol löste einen 404 aus.

### Sicherheit

- Der Discord-Bot ist standardmäßig nicht geladen. Sein Token wird nie angezeigt oder geloggt und liegt in `panel.json` (nur für den Besitzer lesbar).

### Was sich ändert

- Es gibt neue Dateien im Panel-Ordner: `uninstall.sh`, `SECURITY.md`, `CHANGELOG.md`. Mit `git pull` kommen sie von selbst.
- Wer `install.sh` ohne `PANEL_PORT` erneut startet, behält jetzt den bisherigen Port. Früher setzte es ihn auf 8095 zurück.
- Die Netzwerk-Einstellungen aus `install.sh` stehen in `/etc/sysctl.d/99-server-management.conf`. Wer sie nicht will, installiert mit `TUNE_NETWORK=0` oder löscht die Datei.
- Minecraft startet mit anderen Java-Flags, solange es nicht abgeschaltet ist (`JVM_TUNING` in `server/games/minecraft.js`).

### Noch nicht auf einem echten Server geprüft

- Das Tuning laufender Server (Java-Flags, Wine, AssettoServer, Netzwerk) und die niedrige Priorität von Backups.
- Die Dateiformate von Minecraft 26.x auf der Seite „Welt & Regeln“ und die Live-Befehle für Datapacks.
- Die playit-Funktionen (eigene Tunnel, Standort, Ping) mit einem echten Konto.
- Der Discord-Bot gegen echtes Discord.
- Wie 2.0.0: MX Bikes unter Wine, Live-Timing und Remote-Admin gegen den echten Server, ein echter Start von Minecraft und Assetto Corsa, das Update im Panel als Dienst.

## 2.0.0 (20.12.2026)

### Neu

- Meldungen an einen Discord-Kanal über einen Webhook: Start, Stopp, Absturz, Aufgegeben, neue Spielversion, Probleme mit playit.
- Verlauf der Auslastung als Diagramme in den Einstellungen.
- Hinweis auf neue Spielversionen für Minecraft und Assetto Corsa.
- Die Installation als App auf dem Handy ist vorbereitet, aber ausgeschaltet.
- Sicherheitsübersicht in `docs/sicherheit.md`, Messwerte in `docs/leistung.md`.
- Messskripte für Server und Browser (`scripts/bench.mjs`, `scripts/bench-browser.mjs`).

### Schneller

- Mod-Listen, Verlauf und die Live-Konsole kosten deutlich weniger CPU. Die Messwerte stehen in [docs/leistung.md](docs/leistung.md), gemessen auf Windows.
- Die Seite startet mit einer Anfrage weniger. `app.js` und `style.css` bleiben ein Jahr im Browser-Cache und werden bei neuer Version über einen Hash neu geladen.

### Sicherheit

- Prüfung von Host-Namen und Herkunft einer Anfrage gegen fremde Webseiten (CSRF, DNS-Rebinding). Ein unbekannter Name bekommt die Seite mit HTTP 421 und der Anleitung.
- Sicherheits-Header auf jeder Antwort, Upload-Grenzen, Archive werden vor dem Entpacken auf Links und Archivbomben geprüft.
- Downloads von Dritten gehen nicht mehr an Adressen im eigenen Netz.
- playit und AssettoServer werden nur von GitHub geladen, die Prüfsumme wird kontrolliert.
- Das Panel aktualisiert sich nur von der erwarteten GitHub-Adresse, `npm` läuft dabei ohne Install-Skripte.
- Dateien in `data/` sind nur für den Panel-Benutzer lesbar. Das Passwort braucht mindestens 8 Zeichen.
- Der Dienst läuft mit `NoNewPrivileges` und `ProtectSystem=full`. `install.sh` bricht ab, wenn es als root laufen würde.
- Links aus fremden Daten werden nur als http(s) übernommen, Fehlertexte in Jobs enthalten keine Pfade mehr.

### Behoben

- Passwortwechsel gibt dem Browser ein neues Cookie.
- Zeilenumbrüche in Befehlen an Konsole und Remote-Admin werden überall entfernt.
- Proxy und Tailscale werden als Namen zugelassen (`MXB_ALLOWED_HOSTS`, `.ts.net`).

### Was sich ändert

- Das Panel antwortet nur auf bekannte Namen. Wer es über einen eigenen Namen aufruft, trägt ihn ein (README, „Sicherheit“).
- `install.sh` läuft nicht mehr als root. Es braucht einen normalen Benutzer mit sudo.
- Neue Passwörter brauchen mindestens 8 Zeichen.

### Noch nicht auf einem echten Server geprüft

- MX Bikes unter Wine, Live-Timing und Remote-Admin gegen den echten Server.
- playit.gg mit einem echten Konto.
- Ein echter Start von Minecraft und Assetto Corsa auf Linux.
- Das Update im Panel als Dienst.
- Die Dienst-Härtung und die Dateirechte auf Linux.

## 1.0.0 (20.12.2026)

Erste Version.

- Ein Panel für MX Bikes (mit Wine), Minecraft (Fabric) und Assetto Corsa (AssettoServer).
- „Alles einrichten“ pro Spiel: laden, installieren, erreichbar machen, starten.
- Strecken und Bikes von mxb-mods.com, Mods von Modrinth, Live-Timing, Konsole und Admin-Knöpfe.
- Erreichbarkeit über playit.gg oder UPnP mit Anleitungen für gängige Router.
- Neustart nach Absturz, Start beim Hochfahren, Zeitplan, tägliche Minecraft-Backups.
- CPU-Kerne und RAM pro Spiel, Panel-Passwort, Abmelden anderer Geräte.
- Update über das Panel (GitHub) und `install.sh` für Ubuntu.
