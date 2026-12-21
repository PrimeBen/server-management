# Discord-Bot (vorbereitet)

Der Bot lässt Leute auf deinem Discord-Server die Spielserver ansehen, starten und stoppen. Er ist fertig eingebaut, aber **aus**: ohne den Schalter unten lädt das Panel den Code nicht, zeigt keinen Abschnitt in den Einstellungen und macht keine Verbindung zu Discord.

**Nicht getestet:** Die Befehlslogik und die Panel-Seite sind mit Attrappen getestet. Die Anbindung an Discord (`server/discord-transport.js`) ist nach der Dokumentation von discord.js v14 geschrieben, aber noch nie mit der echten Bibliothek oder echtem Discord gelaufen. Rechne beim ersten Einschalten mit Kleinigkeiten. Auch dass Discord eine Antwort innerhalb von 3 Sekunden erwartet, ist nur angenommen (Neustarts laufen deshalb nach der Antwort weiter).

## Befehle

Jedes Spiel hat einen eigenen Befehl: `/mxbikes`, `/assetto` und `/minecraft`. Dazu gibt es `/server status` für alle auf einen Blick.

| Unterbefehl | Wer | Wirkung |
| --- | --- | --- |
| `/<spiel> status` | alle, oder nur Erlaubte | läuft oder gestoppt, seit wann, Fahrerzahl |
| `/<spiel> spieler` | wie Status | wer gerade online ist (bei Minecraft und Assetto aus der Spielerliste, bei MX Bikes mit Startnummer) |
| `/<spiel> start` | nur Erlaubte | startet den Server |
| `/<spiel> stop` | nur Erlaubte | fragt mit den Knöpfen „Ja, stoppen“ und „Abbrechen“ nach |
| `/<spiel> restart` | nur Erlaubte | stoppt, wartet, startet |
| `/mxbikes session <sitzung>` | nur Erlaubte | startet die Session (`!start …`), Server muss laufen |
| `/mxbikes kick <fahrer>` | nur Erlaubte | wirft den Fahrer mit dieser Startnummer raus |
| `/mxbikes nachricht <text>` | nur Erlaubte | Nachricht an alle im Server-Chat, höchstens 120 Zeichen, nichts mit „!“ am Anfang |
| `/assetto runden` | wie Status | die fünf schnellsten gültigen Runden (aus der Konsole des Servers mitgelesen) |

Die älteren Formen `/server start spiel:…` und `/spieler` werden nicht mehr angeboten. Discord zeigt die neuen Befehle erst nach einem Neuverbinden („Verbinden und testen“).

Die MX-Befehle senden immer genau einen festen Befehl mit geprüften Werten. Der Bot führt nie freie Konsolenbefehle aus und erwähnt niemanden. Pro Person gilt eine Wartezeit von 5 Sekunden, insgesamt höchstens 10 Starts, Stopps und Neustarts pro Minute, und pro Spiel läuft immer nur eine Aktion.

## Einrichten

1. Auf https://discord.com/developers/applications eine **New Application** anlegen.
2. Reiter **Bot**: **Reset Token**, den Token kopieren (wird nur einmal gezeigt). Die „Privileged Gateway Intents“ bleiben **alle aus**.
3. Reiter **OAuth2 → URL Generator**: Scopes `bot` und `applications.commands`. Bei den Bot-Rechten höchstens „Send Messages“, besser keine. Die erzeugte URL öffnen und den Bot auf deinen Server einladen.
4. In Discord Einstellungen → Erweitert → **Entwicklermodus** einschalten. Rechtsklick auf dich oder eine Rolle → **ID kopieren**.
5. Auf dem Server einschalten:
   ```
   sudo systemctl edit mxb-panel      # eintragen: [Service]  Environment=MXB_DISCORD_BOT=1
   cd <Panel-Ordner> && npm install discord.js
   sudo systemctl restart mxb-panel
   ```
6. Im Panel: Einstellungen → **Discord-Bot**: Token, Personen- und/oder Rollen-IDs eintragen, „Bot einschalten“ anhaken, **Speichern**, dann **Verbinden und testen**. Globale Befehle brauchen manchmal ein paar Minuten, bis Discord sie anzeigt.

Ausschalten: den Haken entfernen, oder `MXB_DISCORD_BOT` wieder entfernen und neu starten.

## Risiken

- Der **Token ist ein Passwort** für den Bot. Er liegt wie der Webhook in `panel.json` (nur für den Besitzer lesbar) und wird nie angezeigt oder geloggt. Bei Verdacht im Developer Portal „Reset Token“.
- Wer in der Liste steht (Person oder Rolle), kann Server starten und stoppen. Sind beide Listen leer, darf **niemand** starten oder stoppen. Gib Rollen nur an Leute, denen du das zutraust.
- Der Status ist standardmäßig für alle sichtbar. Er enthält keine Adressen, Passwörter oder Pfade. Mit ausgeschaltetem „Status darf jeder sehen“ dürfen ihn nur Erlaubte abfragen.
- `discord.js` ist bewusst keine Abhängigkeit des Panels. Prüfe das Paket, bevor du es installierst, und halte es aktuell.
