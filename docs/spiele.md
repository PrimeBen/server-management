# Minecraft und Assetto Corsa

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
