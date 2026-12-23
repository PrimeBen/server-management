# Minecraft, Assetto Corsa und BeamMP

## Minecraft (Java, Fabric)

„Minecraft installieren“ lädt den Fabric-Server und die Fabric API. Die Version wählst du schon vor der Installation, mit der Checkbox „Snapshots anzeigen“ auch Snapshots. Ohne Wahl nimmt das Panel die neueste. Das Panel meldet später, wenn es eine neue Version gibt.

Unter „Mods“ suchst du Mods auf Modrinth und installierst sie mit einem Klick. Benötigte Zusatz-Mods kommen automatisch mit. „Nach Updates suchen“ zeigt, welche Mods eine neuere Version haben, „Alle aktualisieren“ holt sie. Eigene Mods lädst du als `.jar` hoch, mehrere auf einmal, oder als ZIP. Aus einer ZIP nimmt das Panel alle `.jar`-Dateien, auch aus Unterordnern. Es müssen Fabric-Mods für dieselbe Minecraft-Version sein. Jeder Spieler braucht dieselben Mods (mit Fabric) auf seinem PC.

Die Seite „Welt & Regeln“ zeigt Spielregeln, Datapacks und Server-Einstellungen, [docs/minecraft-einstellungen.md](minecraft-einstellungen.md) erklärt, woher die Werte kommen.

Minecraft 26.x braucht Java 25, ältere Versionen Java 21. `install.sh` installiert beide, soweit Ubuntu die Pakete hat. Das Panel nimmt automatisch die passende Version aus `/usr/lib/jvm`. Fehlt genau diese, nimmt es die nächst neuere, z. B. Java 21 für Minecraft 1.20.1.

Backups laufen jeden Tag ab 4 Uhr automatisch, die letzten 10 bleiben. Herunterladen und Wiederherstellen kannst du unter „Backups“. Whitelist, OP, Kicken und Bannen gehen per Klick, der Server muss dafür laufen.

MX Bikes und Assetto Corsa sichern nur die Konfiguration (MX Bikes: `dedicated.ini` und Profile, Assetto: Ordner `cfg`), keine Mods, Autos oder Spieldateien. Gleiche Regeln: täglich ab 4 Uhr, nur wenn sich etwas geändert hat, die letzten 10 bleiben, Wiederherstellen nur bei gestopptem Server (vorher wird der jetzige Stand gesichert). Eigene Backups und die vor einer Wiederherstellung bleiben, bis du sie löschst. Sie liegen in `data/backups/mxbikes/` und `data/games/assetto/backups/`. Auch per `/backup anlegen` im Discord-Bot.

## Assetto Corsa

Das Panel nutzt [AssettoServer](https://github.com/compujuckel/AssettoServer) und lädt es selbst.

Am einfachsten packst du Autos und Strecken mit dem PC-Programm. Du lädst es unter „Autos & Strecken“ als `ac-server-inhalt.cmd` herunter und startest es auf dem Windows-PC mit Doppelklick. Es findet Assetto Corsa über Steam und packt von allen Autos und Strecken, original und Mods, nur die Server-Dateien in eine ZIP auf dem Desktop. Grafik und Sound lässt es weg. Je nach Mods sind das ein paar MB bis einige hundert MB. Die ZIP lädst du im Panel hoch.

„Einrichten und starten“ legt dann ein erstes Rennen fest. Strecke und Autos wählst du im Panel unter „Rennen“, der Content Manager ist dafür nicht nötig. „Verbindung prüfen“ liefert einen Beitritts-Link für den Content Manager samt Liste der benötigten Mods. Einzelne Auto- und Strecken-Mods, z. B. von assettoworld.com, lädst du selbst herunter und ebenfalls unter „Autos & Strecken“ hoch. Jeder Mitspieler braucht dieselben Mods in seinem Assetto Corsa. Freunde verbinden sich im Content Manager direkt per IP und HTTP-Port.

Wer lieber den Content Manager nutzt: Beim Server-Preset den Pfeil neben „Pack“ öffnen und unter Optionen das Ziel „Linux (64-bit)“ wählen, „Include executable“ ausschalten und bei „Server details“ nicht „Via ID in name“ wählen. Die `.tar.gz` lädst du unter „Autos & Strecken“ hoch.

Assetto Corsa nutzt UDP und TCP auf 9600 und HTTP auf 8081. Hinter playit.gg laufen Spiel und HTTP in einem Tunnel mit zwei Ports (Spielport und Spielport + 1), damit der Beitritts-Link und der Content Manager dieselbe IP haben. Das Panel liest die Rundenzeiten aus der Konsole mit (letzte 500, Bestzeit je Fahrer auf der Übersicht, nicht gegen einen echten Server getestet).

## BeamMP (BeamNG.drive)

Das Panel lädt den [BeamMP-Server](https://github.com/BeamMP/BeamMP-Server) von GitHub und prüft die Prüfsumme. Er braucht Linux mit glibc 2.34 oder neuer (Ubuntu ab 22.04).

So richtest du ihn ein:

1. Auf [keymaster.beammp.com](https://keymaster.beammp.com) mit Discord anmelden, links „Keys“, dann „+“. Einen Namen eingeben, „Create“ klicken und den Key kopieren. Er ist wie ein Passwort und gilt für einen Server.
2. Oben im Panel „BeamMP“ wählen, unter „Einstellungen“ den AuthKey einfügen und „Speichern“.
3. Unter „Übersicht“ auf „Alles einrichten und starten“ klicken. Die Liste dort zeigt, was noch fehlt.
4. Karte und Spielerzahl stehen danach unter „Einstellungen“ und gelten ab dem nächsten Start.

Freunde starten BeamMP, klicken auf „Direct Connect“ und geben IP und Port ein. Beides steht einzeln zum Kopieren auf der Übersicht im Kasten „Das gibst du bei ‚Direct Connect‘ ein“. Läuft der Server über den Router, zeigt „Verbindung prüfen“ den Kasten. Ein Passwort zum Beitreten hat BeamMP nicht. Gäste ohne BeamMP-Konto lassen sich in den Einstellungen aussperren.

Auf der Übersicht kickst du Spieler per Knopf. Eine Nachricht an alle schickst du in der Konsole mit `say Hallo zusammen`. Gibt es eine neue BeamMP-Version, steht das auf der Übersicht.

Unter „Mods“ → „Mods finden“ holst du Mods und Karten von beamng.com mit einem Klick, bei gestopptem Server. Du kannst nach Art und Beliebtheit stöbern oder einen Namen suchen. Die Suchseite von beamng.com lässt nur Browser rein, deshalb liest das Panel die Listen durch, immer fünf Seiten auf einmal; „Mehr laden“ sucht weiter. Findest du eine Mod so nicht, such sie auf beamng.com und füge ihren Link ins Suchfeld ein. Mods, die nur auf fremden Seiten liegen, lädst du von Hand herunter.

Eigene Mods lädst du als `.zip` hoch, ohne sie zu entpacken, ebenfalls bei gestopptem Server. Die Spieler laden sie beim Beitreten vom Server. Eine eigene Karte steht danach unter „Einstellungen“ in der Auswahl. Server-Plugins (Lua) lädt das Panel nicht hoch, sie gehören von Hand nach `data/games/beammp/server/Resources/Server`.

BeamMP nutzt UDP und TCP auf 30814. Hinter playit.gg ist das ein Tunnel für beides, das braucht Premium. Der Port, den playit vergibt, darf anders sein, der Server bleibt auf 30814. Der playit-Agent schließt TCP-Verbindungen nach 60 Sekunden Stille. Beim Fahren passiert das nicht, BeamMP schickt jede Sekunde etwas. Während die Karte lädt, ist die Verbindung aber still: Wer dafür länger als 60 Sekunden braucht, kann rausfliegen. Dann hilft eine kleinere Karte. In der öffentlichen Serverliste steht der Server hinter playit nicht, weil sie eine unerreichbare Adresse zeigen würde.

Damit es flüssig läuft, der Reihe nach:

1. Autos pro Spieler auf 1 lassen. Jedes Auto, auch ein geparktes, geht ständig an alle anderen Spieler.
2. „Max. Spieler“ zum Upload passend wählen. Den geschätzten Bedarf zeigt das Panel direkt neben dem Feld. Miss den Upload am Server und plane höchstens 70 % davon ein.
3. Nur Mods hochladen, die ihr wirklich benutzt. Alle treten einmal vor der gemeinsamen Runde bei, dann sind die Mods schon geladen. Eine unveränderte Mod lädt BeamMP nicht noch mal.
4. Kommen oft Neue dazu, während ihr fahrt: „Mod-Downloads bremsen, solange jemand fährt“ einschalten. Dann lädt nur einer gleichzeitig, die anderen bekommen eine Meldung und treten später bei.
5. Upload aufteilen, damit Downloads die Fahrer nicht ausbremsen: Upload am Server messen, dann im Panel-Ordner `sudo UPLOAD_MBIT=40 bash install.sh` mit deinem Wert statt 40. Das gilt für den ganzen Rechner. Ein zu kleiner Wert bremst alle Spiele, ausschalten geht mit `sudo UPLOAD_MBIT=0 bash install.sh`.
6. Laufen mehrere Spielserver gleichzeitig, stopp die unbenutzten.

Woher die Zahlen kommen und was sich nicht einstellen lässt, steht in [beammp-leistung.md](beammp-leistung.md).

`ServerConfig.toml` schreibt das Panel bei jedem Start neu, Änderungen von Hand gehen verloren. Gesichert werden die Einstellungen (`settings.json`), keine Mods.
