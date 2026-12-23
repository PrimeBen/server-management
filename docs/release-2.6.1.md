# Server Management 2.6.1

BeamNG-Mods laden wieder, der Discord-Bot kann Beitritts-Adressen posten, dazu viele Reparaturen.

## Neu

- Discord-Bot: Beitritts-Kanal. Nach jedem Serverstart steht dort, wie man draufkommt, pro Spiel eine Nachricht. Ein Neustart ersetzt sie, nach einem Stopp steht dort „gerade aus“.
- Discord-Bot: `/ping` zeigt den Ping der Fahrer auf dem Assetto-Server.

## Behoben

- BeamMP: „beamng.com hat keine ZIP geliefert“ beim Laden von Mods.
- Discord-Bot: `/beammp kick` ging nie.
- Exaroton-Import: Die Server-Dateien wurden nicht übernommen. Ein zweites Prüfen während des Imports konnte die Welt löschen.
- MX Bikes: „Beitreten.bat herunterladen“ meldete „Unbekanntes Spiel“.
- MX Bikes: Ein Paket nur mit Lackierungen löschte den ganzen Bike-Ordner. Ein Mod-Update konnte einen zweiten Mod derselben Seite löschen. „Speichern“ nach einem Ladefehler leerte die Rotation.
- Assetto Corsa: ZIPs mit einem zusätzlichen Ordner außen herum bekamen den falschen Streckennamen. „Aufstellung speichern“ löschte von Hand gesetzte Einträge wie `AI=fixed`. Ein zurückgeholtes Backup überschrieb die playit-Ports.
- Panel: Ging die Seite während eines Updates zu, startete das Panel nicht neu.

## Update

Die Seite offen lassen, bis das Panel neu gestartet ist: Dieses Update läuft noch mit dem alten Fehler. War sie zu früh zu, auf dem Server `sudo systemctl restart mxb-panel` eingeben (laufende Spielserver gehen dabei aus).

## Hinweise

- `/ping` und der Beitritts-Kanal sind nicht gegen echtes Discord geprüft, nichts davon unter Linux.
- Bei Bike-Updates können alte Dateien im Ordner bleiben.
- Ohne playit.gg zeigt der Beitritts-Kanal die Internet-Adresse des Anschlusses, an dem der Server steht.
