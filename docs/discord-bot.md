# Discord-Bot

Der Bot lässt Leute auf deinem Discord-Server die Spielserver ansehen, starten und stoppen. Er ist mit dem Panel installiert (`discord.js` kommt bei Installation und Update als optionale Abhängigkeit mit) und **aus**, bis du ihn in den Einstellungen mit einem Token einschaltest.

**Nicht getestet:** Die Befehlslogik und die Panel-Seite sind mit Attrappen getestet. Die Anbindung an Discord (`server/discord-transport.js`) ist nach der Dokumentation von discord.js v14 geschrieben, aber noch nie mit der echten Bibliothek oder echtem Discord gelaufen. Rechne beim ersten Einschalten mit Kleinigkeiten. Auch dass Discord eine Antwort innerhalb von 3 Sekunden erwartet, ist nur angenommen (Neustarts laufen deshalb nach der Antwort weiter).

## Befehle

Jedes Spiel hat einen eigenen Befehl: `/mxbikes`, `/assetto`, `/minecraft` und `/beammp`. Dazu gibt es `/server status` (alle auf einen Blick), `/panel status`, `/backup` und `/gratis`.

| Unterbefehl | Wer | Wirkung |
| --- | --- | --- |
| `/<spiel> status` | alle, oder nur Erlaubte | läuft oder gestoppt, seit wann, Fahrerzahl |
| `/<spiel> spieler` | wie Status | wer gerade online ist (bei Minecraft, Assetto und BeamMP aus der Spielerliste, bei MX Bikes mit Startnummer) |
| `/<spiel> start` | nur Erlaubte | startet den Server |
| `/<spiel> stop` | nur Erlaubte | fragt mit den Knöpfen „Ja, stoppen“ und „Abbrechen“ nach |
| `/<spiel> restart` | nur Erlaubte | stoppt, wartet, startet |
| `/mxbikes strecke` | nur Erlaubte | Strecke aus der Liste wählen (die des Spiels und die installierten). Sie kommt an den Anfang der Rotation. Läuft der Server, startet er dabei neu und Mitfahrer fliegen raus |
| `/mxbikes session <sitzung>` | nur Erlaubte | startet die Session (`!start …`), Server muss laufen |
| `/mxbikes kick <fahrer>` | nur Erlaubte | wirft den Fahrer mit dieser Startnummer raus |
| `/mxbikes nachricht <text>` | nur Erlaubte | Nachricht an alle im Server-Chat, höchstens 120 Zeichen, nichts mit „!“ am Anfang |
| `/beammp strecke` | nur Erlaubte | Strecke aus der Liste wählen (mitgelieferte und die aus installierten Mods). Läuft der Server, startet er dabei neu und Mitfahrer fliegen raus |
| `/beammp kick <spieler>` | nur Erlaubte | wirft den Spieler mit genau diesem Namen raus |
| `/beammp nachricht <text>` | nur Erlaubte | Nachricht an alle im Server-Chat, höchstens 120 Zeichen |
| `/ping` | wie Status | Ping jedes Fahrers auf dem Assetto-Server (bei BeamMP gibt es den Wert nicht, bei MX Bikes wurde keiner gefunden, Minecraft bräuchte eine Zusatz-Mod) |
| `/<spiel> adresse` | wie Status | Adresse zum Beitreten, nie das Passwort. Läuft das Spiel über den Router, ist das deine öffentliche IP |
| `/minecraft backup` | nur Erlaubte | legt ein Backup der Welt an |
| `/minecraft whitelist <aktion> <name>` | nur Erlaubte | Spieler hinzufügen oder entfernen |
| `/backup anlegen <spiel>` | nur Erlaubte | legt ein Backup an (Minecraft: Welt, MX Bikes, Assetto und BeamMP: Konfiguration); das Ergebnis geht auch in den Backup-Kanal |
| `/backup liste <spiel>` | nur Erlaubte | die letzten Backups |
| `/panel status` | wie Status | Auslastung und Laufzeit des Panels |
| `/gratis` | wie Status | aktuell kostenlose Spiele bei Epic und Steam |
| `/assetto runden` | wie Status | die fünf schnellsten gültigen Runden (aus der Konsole des Servers mitgelesen) |

Die älteren Formen `/server start spiel:…` und `/spieler` werden nicht mehr angeboten. Discord zeigt die neuen Befehle erst nach einem Neuverbinden („Verbinden und testen“).

Die MX-Befehle senden immer genau einen festen Befehl mit geprüften Werten. Der Bot führt nie freie Konsolenbefehle aus und erwähnt niemanden. Pro Person gilt eine Wartezeit von 5 Sekunden, insgesamt höchstens 10 Starts, Stopps und Neustarts pro Minute, und pro Spiel läuft immer nur eine Aktion.

## Stündliche Übersicht und „Panel aus“

Im Statuskanal schickt der Bot beim Verbinden und danach jede Stunde eine Übersicht aller Server („Aktualisiert vor X Minuten“, das zählt Discord selbst mit). Erst wird die neue gesendet, dann die alte gelöscht, es bleibt immer nur die neueste stehen. Beendest du das Panel sauber (Neustart, Update, Stopp), ändert der Bot die letzte Übersicht in „Panel aus“. Bei einem Absturz oder Stromausfall kann er nichts schreiben: dann siehst du nur, dass die Zeit in der Übersicht stehen bleibt.

## Kostenlose Spiele

Unter „Kanal-ID für kostenlose Spiele“ trägst du einen Kanal ein. Der Bot fragt alle drei Stunden Epic (öffentliche Schnittstelle) und den Steam-Store (undokumentierte Rabattliste, nur 100 % Rabatt auf Spiele, die sonst Geld kosten) ab und meldet jedes Spiel einmal. `/gratis` zeigt die aktuelle Liste sofort. Steam hat solche Aktionen nur wenige Male im Jahr.

## In welchen Kanälen der Bot Befehle annimmt

Unter Einstellungen → Discord-Bot → **Befehlskanäle** trägst du die Kanal-IDs ein (Komma getrennt). Der Bot antwortet auf Befehle und Knöpfe nur dort. In jedem anderen Kanal sagt er „In diesem Kanal nehme ich keine Befehle an.“ Leer heißt: in jedem Kanal. Die Befehle selbst darf trotzdem nur, wer unter Personen oder Rollen steht.

## Backup- und Rennergebnisse in einen Kanal

Unter Einstellungen → Discord-Bot gibt es **Kanal-ID für Rennergebnisse** und **Kanal-ID für Backup-Meldungen**. Bleibt der Backup-Kanal leer, gehen die Backups in den Ergebnis-Kanal. Im Backup-Kanal meldet der Bot jedes Backup (Minecraft, MX Bikes, Assetto) mit Ergebnis oder Fehler, Wiederherstellen und Löschen sowie Warnungen (Platte unter 2 GB frei, Konfiguration geändert, aber seit über 48 Stunden kein Backup). Ein gleicher Fehler beim automatischen Backup kommt nur einmal pro Tag, eine Warnung nur einmal, bis sie vorbei ist.

In den Backup-Kanal kommt auch die Log-Datei von „Problem melden“ (Zahnrad), mit Spielernamen und IP-Adressen. Bei MX Bikes, Assetto und BeamMP hängt die Konfiguration als Textdatei an, Passwörter und Schlüssel sind durch `***` ersetzt (das Backup selbst bleibt vollständig). **Der Anhang enthält trotzdem Namen und GUIDs aus der Startliste und Servereinstellungen: nimm als Backup-Kanal einen, den nur du und deine Admins sehen.** Bei Minecraft gibt es nur die Meldung. In den Ergebnis-Kanal kommt das Ergebnis jeder MX-Bikes-Session aus dem Live-Timing: Reihenfolge nach Runden und Zeit der letzten Runde, im Training nach bester Runde, nicht die Wertung des Spiels. Assetto Corsa meldet keine Ergebnisse, weil die Konsole kein Session-Ende ausgibt. Der Bot braucht in beiden Kanälen **Nachrichten senden** und **Links einbetten**, im Backup-Kanal auch **Dateien anhängen**. Sind beide Felder leer, ist alles aus. Nicht gegen echtes Discord getestet.

## Beitritts-Kanal

Unter Einstellungen → Discord-Bot → **Beitritts-Kanal** trägst du eine Kanal-ID ein. Sobald ein Server startet, schreibt der Bot dort, wie man draufkommt: die Adresse, bei Assetto Corsa zusätzlich den Beitritts-Link, bei MX Bikes die Startoption für Steam. Pro Spiel gibt es eine Nachricht. Startet der Server neu, wird nur diese ersetzt; wird er gestoppt, steht dort „gerade aus“. Passwörter stehen nie darin. Ohne playit.gg kennt das Panel die Adresse nur, wenn der Port per UPnP im Router freigegeben ist. Die Nachricht ist eine farbige Karte je Spiel, Adressen lassen sich mit einem Klick kopieren. Der Bot braucht in dem Kanal **Kanal ansehen**, **Nachrichten senden**, **Links einbetten** und **Nachrichtenverlauf lesen** (sonst bleiben alte Nachrichten stehen). Ist bei MX Bikes ZeroTier ausgewählt, hängt an der Karte die Datei „ZeroTier-Vorrang.bat“ (damit steht der Server im Spiel unter „Race“ → „Local“). Dafür braucht der Bot dort auch **Dateien anhängen**, sonst kommt die Karte ohne die Datei. Am besten ein Kanal, in dem nur der Bot schreibt.

## Statusmeldungen in einen Kanal

Unter Einstellungen → Discord-Bot kannst du eine **Kanal-ID** eintragen (Rechtsklick auf den Kanal → ID kopieren). Der Bot schreibt dann dort, wenn ein Server startet, stoppt oder abstürzt. Der Kanal darf ein anderer sein als der, in dem du Befehle schickst. Welche Ereignisse gemeldet werden, stellst du wie bei den Webhook-Nachrichten unter „Benachrichtigungen“ ein. Die Meldungen kommen als farbige Karte wie die Übersicht. „Server gestartet“ und „Server gestoppt“ löscht der Bot nach etwa zwei Stunden wieder, Abstürze und andere Meldungen bleiben stehen. Dafür braucht er zusätzlich das Recht **Nachrichtenverlauf lesen**. Nachrichten über den Webhook löscht er nicht. Der Bot braucht in dem Kanal die Rechte **Nachrichten senden** und **Links einbetten**. Leer lassen schaltet die Meldungen aus. Beides geht auch zusammen: Webhook und Bot-Kanal bekommen dieselben Ereignisse.

## Einrichten

1. Auf https://discord.com/developers/applications eine **New Application** anlegen.
2. Reiter **Bot**: **Reset Token**, den Token kopieren (wird nur einmal gezeigt). Die „Privileged Gateway Intents“ bleiben **alle aus**.
3. Reiter **OAuth2 → URL Generator**: Scopes `bot` und `applications.commands`. Bei den Bot-Rechten nur „Send Messages“, „Embed Links“ und „Attach Files“ (die letzten beiden für Übersicht, Gratisspiele, Ergebnis- und Backup-Kanal), besser nur in den Kanälen, in denen der Bot schreiben soll. Die erzeugte URL öffnen und den Bot auf deinen Server einladen.
4. In Discord Einstellungen → Erweitert → **Entwicklermodus** einschalten. Rechtsklick auf dich oder eine Rolle → **ID kopieren**.
5. Im Panel: Einstellungen → **Discord-Bot**: Token, Personen- und/oder Rollen-IDs eintragen, „Bot einschalten“ anhaken, **Speichern**, dann **Verbinden und testen**. Globale Befehle brauchen manchmal ein paar Minuten, bis Discord sie anzeigt.

Ausschalten: den Haken entfernen. Ganz entfernen (keine Routen, kein Abschnitt): `MXB_DISCORD_BOT=0` in der Dienstdatei setzen (`sudo systemctl edit mxb-panel`, `[Service]` und `Environment=MXB_DISCORD_BOT=0`) und neu starten.

## Risiken

- Der **Token ist ein Passwort** für den Bot. Er liegt wie der Webhook in `panel.json` (nur für den Besitzer lesbar) und wird nie angezeigt oder geloggt. Bei Verdacht im Developer Portal „Reset Token“.
- Wer in der Liste steht (Person oder Rolle), kann Server starten und stoppen. Sind beide Listen leer, darf **niemand** starten oder stoppen. Gib Rollen nur an Leute, denen du das zutraust.
- Der Status ist standardmäßig für alle sichtbar. Er enthält keine Adressen, Passwörter oder Pfade. Mit ausgeschaltetem „Status darf jeder sehen“ dürfen ihn nur Erlaubte abfragen.
- `discord.js` ist eine optionale Abhängigkeit (`package.json`) mit einigen weiteren Paketen. Es wird nur geladen, wenn der Bot sich verbindet. Installiert wird es bei Installation und Update. Fehlt es (zum Beispiel weil npm es nicht laden konnte), sagt der Bot das in den Einstellungen: dann im Panel-Ordner `npm install --omit=dev` ausführen.
