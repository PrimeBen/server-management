# Server Management 2.1.0

Diese Version macht Minecraft und playit.gg ausgereifter und bringt Tuning für laufende Server. Neue Funktionen für MX Bikes gibt es kaum, dort ging es um Randfälle.

## Neu

- Minecraft: Version schon vor der Installation wählen, auch Snapshots.
- Minecraft: Mod-Seite mit Update-Erkennung und „Alle aktualisieren“. Eigene Mods als `.jar` oder als ZIP hochladen.
- Minecraft: Seite „Welt & Regeln“ für Spielregeln, Datapacks und Server-Einstellungen.
- playit.gg: eigene Tunnel (z. B. Dynmap), Standort wählen, Ping mit Schwankung und Verlusten.
- „Verbindung prüfen“ endet mit einem Urteil in einem Satz.
- MX Bikes: Standardstrecken als Ersatzliste, Bikes nach Klasse sortiert.
- Erledigte Aufgaben lassen sich mit dem x ausblenden.
- Die Seitenleiste zeigt CPU und RAM des laufenden Spiels.
- `uninstall.sh` entfernt den Dienst und fragt vor Firewall und Netzwerk-Einstellungen. `data/` bleibt immer.
- Der Discord-Bot ist vorbereitet, aber ausgeschaltet (`MXB_DISCORD_BOT=1`).

## Schneller

- Backups, Entpacken und Installieren laufen mit niedriger Priorität und stören laufende Spiele weniger.
- Minecraft startet mit abgestimmten Java-Flags, Wine und AssettoServer mit eigenen Einstellungen, dazu Netzwerk-Einstellungen für Spielverkehr.
- Die Live-Verbindung des Panels hat keine Verzögerung durch Nagle mehr.

## Sicherer

- Alles seit 2.0.0 wurde noch einmal geprüft: Mod-Panel, ZIP-Annahme, Welt-Dateien, playit-Tunnel, Discord und Update. Es gab keinen ausnutzbaren Fund. Neue Tests sichern das ab, siehe `docs/sicherheit.md`.

## Behoben

- Der Zahnrad-Knopf verdeckt auf dem Handy keine Knöpfe mehr, kleine Knöpfe sind mindestens 32 Pixel hoch.
- „Welt & Regeln“ schreibt nichts, wenn eine Regel abgelehnt wird.
- Ein unterbrochener Austausch der Spieldateien wird beim Start abgeschlossen.
- Eine beschädigte `mods.json` bricht die Mod-Liste nicht mehr.
- „Alle aktualisieren“ holt zwischenzeitlich entfernte Mods nicht zurück.
- ZIP mit mehreren Strecken: Nur Spieler-Versionen mit Server-Gegenstück werden ausgelassen.
- Live-Timing ignoriert kaputte Pakete.
- `install.sh` läuft auch mit `%` im Pfad, ohne Terminal und wenn `hostname` fehlschlägt.

## Was sich ändert

- Wer `install.sh` ohne `PANEL_PORT` erneut startet, behält den bisherigen Port. Früher wurde er auf 8095 zurückgesetzt.
- `install.sh` schreibt `/etc/sysctl.d/99-server-management.conf`. Abschalten mit `TUNE_NETWORK=0`, rückgängig mit `sudo rm` auf die Datei und `sudo sysctl --system`.
- Minecraft startet mit anderen Java-Flags. Abschalten über `JVM_TUNING` in `server/games/minecraft.js`.

## Noch nicht getestet

Entwickelt auf Windows, getestet mit Attrappen. Auf einem echten Linux-Server fehlen:

- das Tuning laufender Server und die Netzwerk-Einstellungen,
- die Dateiformate von Minecraft 26.x auf „Welt & Regeln“,
- die playit-Funktionen mit einem echten Konto,
- der Discord-Bot gegen echtes Discord,
- wie in 2.0.0: MX Bikes unter Wine, Live-Timing und Remote-Admin gegen den echten Server, ein echter Start von Minecraft und Assetto Corsa.

## Installation

Neu auf einem Ubuntu-Server:

```bash
git clone https://github.com/PrimeBen/server-management.git
cd server-management
sudo bash install.sh
```

Bestehende Installation: im Panel unten rechts auf das Zahnrad, unter „Updates“ auf „Nach Updates suchen“ und „Jetzt aktualisieren“. Laufende Spielserver gehen dabei aus. Von Hand: `git pull`, dann `sudo bash install.sh`. Einstellungen, Spiele und Welten bleiben in `data/` erhalten.

Alle Änderungen stehen in [CHANGELOG.md](../CHANGELOG.md).
