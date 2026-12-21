# Leistung: Messungen vorher / nachher

Gemessen mit `node scripts/bench.mjs` (Server) und `node scripts/bench-browser.mjs` (Edge headless, CDP).
Beide starten das Panel auf einem Zufallsport (18000–19999) mit festen Testdaten in einem Temp-Ordner
(200 bzw. 1000 Mods je Art, 7 Tage Verlauf, 1500 Einträge in der mxb-mods-Liste) und räumen danach auf.
Alle Zahlen sind auf einem Windows-11-Rechner gemessen (Node 26), nicht auf dem Linux-Server, und gelten dort nur der Größenordnung nach. Werte sind Median (p50) bzw. Mittel.

| Messung | vorher | nachher |
|---|---|---|
| `GET /api/installed` (200 Mods + 200 Bikes) | 4,4 ms | 1,3 ms (304 bei Wiederholung) |
| `GET /api/installed` bei 1500 + 1500 Mods | 14 ms | ca. 1,5 ms |
| `GET /api/installed` unter Last (2000 Log-Zeilen/s) | 4,5 ms | 1,3 ms |
| `GET /api/history?range=7d` | 7,5 ms | 0,4 ms (304: 0,2 ms) |
| Server-CPU, 20 SSE-Clients, 2000 Log-Zeilen/s | 10,3 % | 0,9 % |
| RSS nach dieser Last | 131 MB | 86 MB |
| Konsole im Browser bei 2000 Zeilen/s: Hauptthread belegt | 32 % | 5 % |
| Layouts der Konsole in 5 s | 289 | 42 |
| Mod-Seite mit 2000 Mods: Aufbau + Layout | 258 ms | 63 ms |
| Wiederholungsbesuch bei 60 ms Latenz: letzte Antwort | 420–450 ms | 275–290 ms |
| Kaltstart bis „läuft auf“ | 187 ms | 189 ms (unverändert) |
| RSS im Leerlauf | 69 MB | 68 MB (unverändert) |

## Was geändert wurde

- **Live-Ereignisse** (`server/index.js`): Meldungen innerhalb von 20 ms gehen als ein Schreibvorgang an jeden Client,
  statt eines pro Zeile. Reihenfolge bleibt, ein neu verbundener Client bekommt keine Zeile doppelt.
- **Konsole** (`public/app.js`): Zeilen werden alle 100 ms statt pro Frame eingefügt (weniger Neuberechnung des Layouts).
- **Mod-Listen** (`public/style.css`): `content-visibility: auto`, Zeilen außerhalb des Bildschirms werden nicht gelayoutet.
- **Installierte Mods** (`server/mxbikes-routes.js`, `server/files.js`): Antwort wird zwischengespeichert und neu gebaut,
  sobald sich sources.json, die Konfiguration, eine gelesene Mod-Liste (mtime) oder die mxb-mods-Listen ändern.
  mtimes der letzten 2 Sekunden gelten nicht als sicher, dann wird nicht gespeichert.
- **Verlauf** (`server/history.js`, `server/index.js`): Ergebnis je Zeitraum bis zum nächsten Messpunkt (höchstens eine Minute) wiederverwendet, einmal kodiert.
- **Seitenstart** (`public/app.js`): `/api/games` wird gleichzeitig mit `/api/me` angefragt.
- **Statische Dateien** (`server/index.js`): `index.html` verweist auf `app.js?v=<Hash>` und `style.css?v=<Hash>`,
  diese URLs werden ein Jahr gecacht. Nur die aktuelle Version, andere `?v=` werden wie bisher geprüft.

## Gemessen und bewusst gelassen

- Kaltstart: 140 von 180 ms sind `require('express')`, eigener Code ca. 40 ms.
- `/api/system`, `/api/games`, `/api/g/minecraft`, `/api/schedule`, `/api/settings`, `/api/notify`: alle unter 1 ms.
- `/api/setup`: 4,3 ms, fast nur `os.networkInterfaces()` unter Windows. Auf Linux auf dem Server prüfen.
- Minütliche Timer (Verlauf, Zeitplan, Benachrichtigungen, Sitzungen): Leerlauf mit 20 Clients unter 0,2 % CPU.
- `app.js` (101 KB, 31 KB gzip): Parsen zählt nicht als Long Task, Aufteilen lohnt nicht.
- SSE-Init mit vollem Log (1000 Zeilen): 115 KB je Verbindung, unkomprimiert. Komprimierung bräuchte einen
  gzip-Strom mit Flush pro Meldung, das ist hinter nginx heikel. Das Log zu kürzen würde das Verhalten ändern.
- Mod-Browser mit 1500 Karten: 8 ms für alle Seiten, bereits angehängt statt neu gebaut.
- Der Messwert „Event-Loop p99“ zeigt unter Windows ca. 15 ms durch die Timer-Auflösung, nicht durch Last.
