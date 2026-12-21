# Minecraft: Seite „Welt & Regeln“

Neue Seite unter der Spielseite von Minecraft (zwischen „Einstellungen“ und „Mods“). Die bestehende Seite „Einstellungen“ bleibt unverändert. `difficulty`, `hardcore` und `level-seed` erscheinen auf beiden Seiten: beide schreiben dieselbe Zeile in `server.properties`.

## Wo die Werte herkommen

| Bereich | Quelle | Wann wirksam |
|---|---|---|
| Welten, Server, Spawning, Leistung | `server.properties` (Panel-Schreiber mit Escaping, atomar per Temp-Datei und Umbenennen) | nächster Start |
| Spielregeln lesen | `world/data/minecraft/game_rules.dat` (26.x) oder `level.dat` (`GameRules`/`game_rules`) | gespeicherter Stand der Welt |
| Spielregeln ändern | Konsole `gamerule <name> <wert>` plus `save-all`, nur bei laufendem Server | sofort |
| Datapacks, Funktionen, Seed, Bonustruhe | `level.dat` (nur lesen); Datapacks über `datapack enable/disable "<name>"` bei laufendem Server | sofort |

Entscheidung: Das Panel schreibt keine NBT-Dateien. Ein Leser für gzip-NBT ist eingebaut (`server/games/mc-settings.js`), geschrieben wird nie, deshalb gibt es auch kein Backup davor. Nach einer Änderung zeigt die Seite den eben gesetzten Wert (aus dem Speicher), bis sich der Serverstatus ändert. `level.dat` wird erst beim Speichern der Welt aktualisiert; die Seite zeigt „Welt gespeichert am …“.

Namen: ab 1.21.11 und 26.x heißen Regeln `keep_inventory`, davor `keepInventory`. Das Panel wählt anhand der installierten Version; Regeln, die es vor 1.21.11 nicht gab, sind dort als „nicht verfügbar“ markiert. Einige alte Regeln waren invertiert (`disableRaids`, `disableElytraMovementCheck`) und werden dort nicht angeboten.

## Sicherheit

- Nur bekannte Schlüssel; unbekannte werden abgelehnt.
- Werte werden typisiert geprüft (Bool, Ganzzahl im Bereich, Auswahl aus fester Liste, Seed ohne Steuerzeichen).
- In die Konsole gelangt nur `gamerule <Schlüssel aus Liste> <true|false|Ziffern>` und `datapack enable|disable "<Name aus der Liste der Welt>"`.
- Der Seed ist nur änderbar, solange keine `level.dat` existiert.

## Nicht gegen einen echten Server geprüft

Getestet sind Parser (Fixture), Validierung, Konsolenbefehle und Routen mit einem Temp-Ordner. Nicht geprüft: das echte Dateiformat von 26.x (`game_rules.dat`, `world_gen_settings.dat`; Wrapper `data` oder nicht und Werttypen sind nach Webquellen angenommen), `enabled_features` und die Bonustruhe in 26.x, die genauen Standardwerte der Regeln, ob alle gelisteten Regeln in jeder Version existieren, und die Live-Befehle `datapack enable/disable` gegen einen laufenden Server. Fehlt eine Datei oder ein Feld, zeigt die Seite Standardwerte und kennzeichnet sie.
