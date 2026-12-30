# Änderungen

Hier steht, was sich in welcher Version geändert hat. Die neueste steht oben.

## 3.3.0 (30.12.2026)

- Discord-Bot: Mit `/mxbikes strecke` wählst du die MX-Bikes-Strecke aus einer Liste. Läuft der Server, startet er dabei neu.
- MX Bikes: Das Panel weist darauf hin, dass das Admin-Fenster im Spiel abstürzen kann, und zeigt, wie es ohne geht.
- „ZeroTier-Vorrang.bat“: Sie wartet ohne Zeitlimit auf MX Bikes, stellt den Vorrang erst zurück, wenn das Spiel 15 Sekunden zu ist, und zeigt Fehler an. Sie warnt vor einem anderen VPN mit Vorrang und startet auch aus Ordnern mit „&“ im Namen.
- MX Bikes: „Overjump Crash“ ließ sich nicht ausschalten, wenn es noch nie gespeichert war. Es gibt jetzt „Standard“, „An“ und „Aus“.
- ZeroTier: Ist der Server in zwei Netzen, nimmt das Panel die Adresse aus dem eingetragenen Netz.

## 3.2.0 (28.12.2026)

- Discord-Bot: Mit `/beammp strecke` wählst du die BeamMP-Strecke aus einer Liste. Läuft der Server, startet er dabei neu.

## 3.1.0 (25.12.2026)

- MX Bikes über ZeroTier: Die Datei „ZeroTier-Vorrang.bat“ (im Panel und an der Discord-Beitritts-Nachricht) sorgt dafür, dass der Server im Spiel unter „Race“ → „Local“ steht.

## 3.0.0 (25.12.2026)

- MX Bikes: neue Einstellungen für Quick Race, Qualifikationstraining, Sighting Lap, Vorqualifikation, Warm-up, Extrarunden, Reifensätze und Wartezeit nach einem Sturz.
- Neues Aussehen.
- Sechs oder mehr offene Tabs legten das Panel lahm: Versteckte Tabs trennen jetzt ihre Verbindung.
- Minecraft: „Alle aktualisieren“ lädt sechs Mods gleichzeitig, viele .jar-Dateien auf einmal gehen viel schneller hoch.
- Minecraft: Backups entstehen viel schneller, als `.tar.zst`. Alte `.tar.gz` bleiben lesbar.
- Assetto Corsa: Grafikdateien werden beim Hochladen nicht mehr entpackt, das Panel steht dabei kürzer still. Die Seiten rechnen weniger.
- „Mods finden“, die Minecraft-Mods-Seite und der erste Seitenaufruf sind schneller da.
- Behoben: Wind und Spurrillen auf „Standard“ schrieben eine leere Zeile. Die ZeroTier-Warnung blieb ohne Internet stehen.

## 2.10.0 (25.12.2026)

- MX Bikes: Auf der Seite „Server“ gibt es den Haken „Overjump Crash“ (ab MX Bikes Beta 21e).
- MX Bikes: Unter „Mehr Einstellungen“ kommen Spurrillen (Stärke, zurücksetzen), Wind (Richtung, Stärke), Streckenoberfläche behalten und echtes Wetter dazu.
- playit.gg: Geht der Agent aus oder startet er nicht (z. B. kein Internet nach einem Neustart), versucht es das Panel weiter: dreimal schnell, dann alle 5 Minuten. Bisher gab es irgendwann auf.
- playit.gg: Alle 10 Minuten prüft das Panel die Tunnel. Ein fehlender oder abgeschalteter Tunnel und ein neuer Port werden gemeldet, ein neuer Adressname wird übernommen.
- ZeroTier (MX Bikes): Verliert der Server die ZeroTier-Adresse, meldet das Panel es.

## 2.9.5 (25.12.2026)

- Mods: Beim Installieren wurden Ordner mit Namen wie „Bonus“, „Optional“, „Extra“ oder „Backup“ weggelassen und mit dem Archiv gelöscht.
- Mods: Ein Vorschaubild in einem Kategorie-Ordner machte aus mehreren Strecken eine unbrauchbare.
- Mods: „Paket löschen“ entfernte auch eine eigene Strecke mit demselben Dateinamen in einer anderen Kategorie.
- Minecraft: Eine Welt ohne `level.dat` kam beim Wiederherstellen durcheinander zurück. Liegt die Welt auf einer anderen Platte, klappt das Wiederherstellen jetzt auch.
- Scheiterte der Neustart nach einem Absturz, wurde er nicht wiederholt.
- BeamMP: Die ausgewählte Karte bleibt, solange eine andere Mod sie mitbringt. Eine verlassene Suche zeigt nicht mehr „Suche läuft“. Lange beamng.com-Links werden angenommen.
- Oberfläche: Die halb getippte ZeroTier-ID bleibt, „Wird geladen“ hängt nach einem Fehler nicht mehr, das Zahnrad verdeckt keine Felder.

## 2.9.4 (25.12.2026)

- Zahnrad: „Problem melden“ schickt die Logs eines Spiels (oder aller) als Textdatei in den Backup-Kanal in Discord. Der Knopf ersetzt „Logs herunterladen“ und braucht den verbundenen Discord-Bot.

## 2.9.3 (25.12.2026)

- Minecraft: Eine Welt in einem Unterordner (z. B. `level-name=worlds/main`) wird jetzt gesichert, wiederhergestellt und beim Import richtig abgelegt. Gewarnt wird nur noch, wenn sie außerhalb des Server-Ordners liegt.
- Uploads: Nach einem Wechsel zu einem anderen Spiel und zurück sind Ladebalken und Text wieder da.

## 2.9.2 (24.12.2026)

- Mods: Beim Installieren konnten Dateien verloren gehen, etwa bei Strecken in Kategorie-Ordnern oder neben Reifen. Ein abgelehntes Archiv lässt den Mod-Ordner jetzt unverändert.
- Mods: Nach einem Strecken-Update bleiben Rotation, Layout und Lackierung erhalten.
- Minecraft: Fehler bei Whitelist-Schalter, Mod-Updates, voller Platte und Backups behoben.
- Assetto Corsa: Wiederherstellen bringt keine alten playit-Ports zurück. Während eines Uploads ist Speichern kurz gesperrt.
- Router: Freigaben werden beim Portwechsel umgezogen und täglich erneuert. Freigaben anderer Geräte, die einen Namen tragen, bleiben unangetastet.
- Oberfläche: Getipptes bleibt beim Neuladen. „Datei speichern“ macht spätere Änderungen nicht mehr rückgängig.
- Discord: ehrlichere Meldungen bei gestopptem Server.
- Sicherheit: playit wird nur noch mit passender Prüfsumme von GitHub geladen. Uploads ohne Anmeldung werden sofort beendet.

## 2.9.1 (24.12.2026)

- MX Bikes: Wer unter „Live“ über „Admin“ Admin wird, behält das auch nach einem Bike-Wechsel mit neuer Startnummer. Das Panel merkt sich dafür die GUID; unter „Live“ steht die Liste „Gemerkte Admins“ mit „Entfernen“. Nicht mit einem echten Server getestet.
- MX Bikes: Bei „Klasse“ kannst du mehrere Klassen anhaken.
- BeamMP: Unter „Einstellungen“ gibt es „Chat in der Konsole mitschreiben“ und „Ausführliche Fehlermeldungen“.

## 2.9.0 (24.12.2026)

- MX Bikes: Neuer dritter Weg unter „Erreichbarkeit“: „Über ZeroTier“, ein virtuelles LAN ohne Portfreigabe. Jeder Mitfahrer braucht ZeroTier. Ob das Spiel den Server dort unter „Race“ → „Local“ zeigt, ist noch nicht getestet.
- MX Bikes: Die „Löschen“-Knöpfe unter „Auf dem Server“ sind rot ausgefüllt, damit man sie nicht mit „Jetzt fahren“ verwechselt.
- Minecraft: Der Whitelist-Schalter verwarf bei laufendem Server Einstellungen, die seit dem Start geändert waren.
- Minecraft: Gleichzeitige Abfragen der Spielerliste (z. B. zwei offene Seiten) schrieben manchmal die Antwort auf `list` in die Konsole.
- Panel: Lag `index.html` mit Windows-Zeilenenden auf der Platte, blockierte der Browser das Skript für das Design.

## 2.8.0 (24.12.2026)

- MX Bikes: Die Klasse wählst du in einem Auswahlfeld, mit den Namen aus dem Spiel.
- MX Bikes: Die Strecken haben eine Suche, die Rotation steht oben. Alles speichert von selbst.
- Einzelne Bikes lassen sich nicht mehr freigeben, nur ganze Klassen. Eine alte Einstellung bleibt, bis du eine Klasse wählst.
- MX Bikes: Unter Linux konnte ein Neustart zu schnell kommen, auch über Discord. Gelöschte OEM-Bikes tauchten wieder auf; ihr Lackierungs-Ordner wird jetzt mitgelöscht, auch mit eigenen Lackierungen. „Jetzt fahren“ verliert keine Auswahl mehr.
- Minecraft: „Stopp“ während eines Backups wurde ignoriert. Eine neue Mod konnte eine benötigte Mod zurücksetzen. Beim Welt-Import von Paper gingen Nether und End verloren. Ein Mod-Upload überschrieb eine benutzte Datei. Abgebrochene Backups blieben liegen.
- Zeitplan: Ein Start kurz nach einem Stopp fiel aus.
- Einrichtung: Getippter Servername und Passwort wurden manchmal überschrieben.
- Kleinigkeiten bei Uploads, Anmelde-Haken, Verlauf, Router-Adresse und `set-password`.

## 2.7.1 (23.12.2026)

- Discord-Bot: Die Beitritts-Karte zeigt bei MX Bikes den Beitritts-Link zum Kopieren (im Browser einfügen, MX Bikes vorher schließen). Anklickbar ist er nicht, Discord lässt solche Links nicht zu.
- BeamMP: Die Mod-Suche auf beamng.com sucht von selbst weiter, bis 20 Treffer da sind oder die Liste zu Ende ist. „Suche abbrechen“ hält sie an.

## 2.7.0 (23.12.2026)

- MX Bikes: Die Bikes des OEM-Pakets stehen in denselben Klassen wie im Spiel (MX1 OEM, MX1-2T OEM, MX2 OEM, MX2-2T OEM, MX3 OEM, MX-E OEM, Classic MX1 und MX2). „Alle“ hakt eine ganze Klasse an. Die Pakete stehen darunter zum Aktualisieren und Löschen.
- MX Bikes: Neuer Knopf „Jetzt fahren“ bei jeder Strecke. Läuft der Server, startet er mit dieser Strecke neu.
- MX Bikes: Bikes mit einem Lackierungs-Ordner standen doppelt in der Liste.

## 2.6.2 (23.12.2026)

- Discord-Bot: Die Nachricht im Beitritts-Kanal ist jetzt eine farbige Karte je Spiel. Adressen lassen sich mit einem Klick kopieren. Der Bot braucht dort zusätzlich das Recht „Links einbetten“.
- Panel: Ein zweiter Start oder `set-password` beendet keine laufenden Spielserver mehr. Passwörter mit Umlaut werden richtig gespeichert.
- MX Bikes: Nach dem Verschieben des Panel-Ordners löschte ein neuer Upload Mods, Einstellungen und Ergebnisse. Profile mit Umlaut fehlten im Backup.
- Minecraft: Ein Versionswechsel bei gestörtem Modrinth verlor Mods und schaltete abgeschaltete wieder ein. Ein Mod konnte eine Abhängigkeit für die falsche Version holen. Das Tages-Backup verhinderte den Autostart. Der Import konnte die falsche Welt nehmen oder halb fertig abbrechen.
- Assetto Corsa: Ein fremdes Paket konnte das Serverprogramm austauschen. Ein Zusatz-Layout ersetzte die ganze Strecke. Der Server konnte während eines Uploads starten.
- Backups: Das automatische Konfigurations-Backup lief öfter als einmal am Tag und verdrängte ältere. Der Zeitplan fiel in der Nacht der Zeitumstellung aus oder lief doppelt.
- Oberfläche: Beim Hochladen landeten Dateien nach einem Wechsel im falschen Spiel oder Ordner. Eine kurz getrennte Verbindung verwarf Eingaben. Doppeltipps luden doppelt hoch.
- playit.gg: Tunnel konnten doppelt entstehen oder gelöschte wiederkommen.
- Discord-Bot: `/minecraft restart` ließ den Server manchmal aus.
- Installation: Das Panel-Passwort landete im Systemprotokoll. Eine deutsche Firewall wurde nicht erkannt.
- Viele kleinere Fehler.
- Pro Tag gibt es höchstens ein automatisches Konfigurations-Backup.
- Ein Strecken-ZIP ergänzt bei Assetto Corsa die vorhandene Strecke. Für eine saubere Neuinstallation löschst du sie vorher.
- Ein neuer Minecraft-Mod schaltet die Mods wieder ein, die er braucht. Ein Versionswechsel bricht ab, wenn Mojang nicht erreichbar ist.
- Darf das Panel seine Einstellungsdatei nicht lesen, startet es nicht mehr mit alten Werten. Dann im Panel-Ordner `sudo bash install.sh` ausführen.

## 2.6.1 (23.12.2026)

- Discord-Bot: Beitritts-Kanal. Nach jedem Serverstart steht dort, wie man draufkommt, pro Spiel eine Nachricht. Ein Neustart ersetzt sie, nach einem Stopp steht dort „gerade aus“.
- Discord-Bot: `/ping` zeigt den Ping der Fahrer auf dem Assetto-Server.
- BeamMP: „beamng.com hat keine ZIP geliefert“ beim Laden von Mods.
- Discord-Bot: `/beammp kick` ging nie.
- Exaroton-Import: Die Server-Dateien wurden nicht übernommen. Ein zweites Prüfen während des Imports konnte die Welt löschen.
- MX Bikes: „Beitreten.bat herunterladen“ meldete „Unbekanntes Spiel“.
- MX Bikes: Ein Paket nur mit Lackierungen löschte den ganzen Bike-Ordner. Ein Mod-Update konnte einen zweiten Mod derselben Seite löschen. „Speichern“ nach einem Ladefehler leerte die Rotation.
- Assetto Corsa: ZIPs mit einem zusätzlichen Ordner außen herum bekamen den falschen Streckennamen. „Aufstellung speichern“ löschte von Hand gesetzte Einträge wie `AI=fixed`. Ein zurückgeholtes Backup überschrieb die playit-Ports.
- Panel: Ging die Seite während eines Updates zu, startete das Panel nicht neu.

## 2.6.0 (23.12.2026)

- playit.gg: Leitet ein Tunnel nicht auf den Port des Servers, korrigiert „Tunnel prüfen“ das jetzt. Die Adresse bleibt gleich.
- BeamMP: Unter „Mods finden“ holst du Autos, Karten und andere Mods von beamng.com mit einem Klick, wie bei Minecraft.
- BeamMP: Die Übersicht zeigt IP und Port für „Direct Connect“ einzeln, jeweils mit Knopf zum Kopieren.

## 2.5.1 (22.12.2026)

- Discord-Bot: `/beammp kick <spieler>` und `/beammp nachricht <text>`.

## 2.5.0 (22.12.2026)

- Erreichbarkeit: Bei jedem Spiel wählst du jetzt „Über playit.gg“ oder „Über den Router“. Das Panel merkt sich die Wahl und hält sich auch bei „Alles einrichten“ daran. Ohne Wahl bleibt es wie bisher: playit.gg, wenn verbunden, sonst der Router.
- Neu: BeamMP (BeamNG.drive). Installieren, starten, Einstellungen, Mods und Karten als ZIP, Spielerliste, Kicken, Hinweis auf neue Versionen, Backups der Einstellungen und Discord-Befehle (`/beammp`) wie bei den anderen Spielen. Der Server braucht einen kostenlosen AuthKey von keymaster.beammp.com. Den Tunnel bei playit.gg (TCP und UDP, braucht Premium) legt das Panel selbst an. Damit es flüssig läuft, schätzt das Panel den nötigen Upload, zeigt die Größe der Mods und bremst auf Wunsch Mod-Downloads, solange jemand fährt. `sudo UPLOAD_MBIT=<Upload> bash install.sh` teilt den Upload so auf, dass Spielverkehr vor Downloads geht (Standard aus). Nicht gegen einen echten BeamMP-Server getestet.

## 2.4.3 (22.12.2026)

- Discord-Bot: „Server gestartet“ und „Server gestoppt“ verschwinden nach etwa zwei Stunden aus dem Statuskanal. Abstürze bleiben stehen. Der Bot braucht dort das Recht „Nachrichtenverlauf lesen“.

## 2.4.2 (22.12.2026)

- Assetto Corsa: Hinter playit.gg flogen nach gut einer Minute ohne TCP-Daten alle Fahrer gleichzeitig raus. Der playit-Agent schließt stille TCP-Verbindungen. Das Panel schaltet deshalb beim Start hinter playit `EnableWeatherFx` aus, dann sendet der Server jede Sekunde Daten. Regen und weiche Wetterwechsel gibt es hinter playit damit nicht. Ohne playit kommt der alte Wert beim nächsten Start zurück.

## 2.4.1 (22.12.2026)

- Panel: Auf einem deutschen Linux erkennt das Update die Meldungen von git wieder.
- Entpacken: Ordner ohne Zugriffsrecht im Archiv brechen den Upload unter Linux nicht mehr ab.

## 2.4.0 (22.12.2026)

- Panel: Die Spiele-Auswahl oben bleibt beim Scrollen sichtbar.
- Assetto Corsa: Es lassen sich nicht mehr Plätze speichern, als die Strecke Boxen hat. Überzählige Fahrer fallen sonst durch die Map.
- Assetto Corsa: Eine Chatnachricht mit dem Text einer Rundenzeile zählt nicht mehr als Runde.
- Discord-Bot: Statusmeldungen (gestartet, gestoppt, abgestürzt …) kommen als farbige Karte wie die Übersicht. Der Bot braucht dafür im Statuskanal „Links einbetten“.
- MX Bikes: Neue Einstellung „Ablauf“ (freies Training oder Sessions). Mit freiem Training, der bisherigen Vorgabe, lässt sich keine Session starten.
- `npm test` läuft jetzt auch mit Node 22. Bisher brach es dort ab, bevor ein Test lief.

## 2.3.0 (22.12.2026)

- Discord-Bot: Backup-Meldungen können in einen eigenen Kanal, getrennt von den Rennergebnissen. Bleibt das Feld leer, gehen sie wie bisher in den Ergebnis-Kanal.

## 2.2.0 (22.12.2026)

### Neu

- Minecraft: Neue Seite „Dateien“ wie bei Exaroton. Du klickst durch den Serverordner, lädst Dateien herunter, hoch (bis 4 GB) und löschst sie, und legst Ordner an. Hochladen und Löschen gehen nur bei ausgeschaltetem Server, nichts außerhalb des Serverordners ist erreichbar.
- Minecraft: Import von einem Exaroton-Server (auf der Seite „Dateien“). Eine ZIP genügt: Das Panel findet die Welt (Ordner mit `level.dat`), den Ordner `config` und die Dateien `server.properties`, `whitelist.json`, `banned-players.json` und `server-icon.png` und zeigt, was es übernimmt. Die Welt ersetzt die jetzige nach einem automatischen Backup. Mods und OP-Liste bleiben unberührt. Port und Weltordner bleiben die des Panels, Exarotons `management-server-*` kommt nicht mit. Ein Resource-Pack steht in der `server.properties` und kommt damit mit. Ist die Welt neuer als der Server, steht eine Warnung da ([docs/exaroton-import.md](docs/exaroton-import.md)).
- Panel: Unter „Anmeldungen“ lässt sich einschalten, dass das Passwort bei jedem Öffnen (neuer Tab, neu gestarteter Browser) verlangt wird. Standard bleibt wie bisher.

- MX Bikes: Unter „Verbindung prüfen“ gibt es `Beitreten.bat` für Freunde. Ein Doppelklick startet MX Bikes über Steam mit `-directconnect` und der IP des playit-Tunnels. Der Serverbrowser im Spiel erreicht einen Server hinter playit nicht, die Datei umgeht das. Mit Beitrittspasswort geht sie nicht, weil das Spiel dort kein Passwort senden kann.

- MX Bikes: Auf der Seite „Live“ gibt es neben jedem Fahrer den Knopf „Admin“ (Chat-Befehl `!admin #Nummer`). Wer über `Beitreten.bat` kommt, kann kein Admin-Passwort senden und wird so zum Admin. Unter „Grundeinstellungen“ steht, wie das Admin-Passwort im Spiel benutzt wird.
- MX Bikes: Nach „Session starten“ prüft das Panel mit dem Live-Timing, ob die Session wirklich gewechselt hat, und sagt es, wenn der Server den Befehl nur bestätigt.

- Panel: Im Zahnrad gibt es „Logs herunterladen (.txt)“ mit der Konsole des Panels und der Spiele. Passwörter, Schlüssel und Webhook-URLs sind geschwärzt, Spielernamen und IPs aus Server-Logs nicht.
- Assetto Corsa: Rundenzeiten. Das Panel liest die Zeile „Lap completed by …“ aus der Konsole mit und zeigt auf der Übersicht die Bestzeit je Fahrer (ohne Runden mit Abkürzung) und die letzten Runden. Gespeichert werden die letzten 500 Runden. Die Zeile stammt aus dem Quellcode von AssettoServer, gegen einen echten Server ist es nicht getestet.
- Temperaturen im Auslastungskasten: CPU, RAM-Module (wo der Riegel einen Sensor hat, z. B. DDR5), Platten (NVMe), Mainboard und GPU mit Last und VRAM (NVIDIA über `nvidia-smi`, AMD über hwmon). Was die Maschine nicht meldet, fehlt einfach. Gelesen höchstens alle 5 Sekunden, ohne eigenen Timer. Unter Windows liest das Panel NVIDIA-GPUs über `nvidia-smi` und alle weiteren Sensoren aus LibreHardwareMonitor oder OpenHardwareMonitor, falls eines davon läuft (sonst fehlen sie). Auf dem Handy bleibt vom Kasten nur die Zeile „Achtung“. Nicht gegen echte Hardware getestet.
- Weniger Ping unter Last (optional): `sudo GAME_PRIORITY=1 bash install.sh` setzt `Nice=-5` für Panel und Spielserver. Standard aus, nicht auf einem echten Linux-Rechner getestet. Netzwerk-Puffer, BBR und das Festlegen von CPU-Kernen gab es schon.
- Backups der Konfiguration für MX Bikes (dedicated.ini, Profile) und Assetto Corsa (Ordner cfg): täglich ab 4 Uhr, wenn sich etwas geändert hat, die letzten 10 bleiben; Backups, Download, Wiederherstellen (nur bei gestopptem Server, mit Sicherung vorher) und Löschen im Panel, auch per `/backup anlegen` und `/backup liste` im Bot. Keine Mods, Autos oder Spieldateien.
- Discord-Bot: eigener Kanal für Ergebnisse (Einstellungen → Discord-Bot → „Kanal-ID für Backup-Ergebnisse und Rennergebnisse“): jedes Backup (Minecraft, MX Bikes, Assetto) mit Ergebnis und Fehlern, Wiederherstellen und Löschen, Warnungen (Platte unter 2 GB, Konfiguration geändert aber über 48 Stunden kein Backup). Die Konfigurationsdatei hängt geschwärzt an (Passwörter und Schlüssel weg). Dazu das Ergebnis jeder MX-Bikes-Session aus dem Live-Timing (Reihenfolge nach Runden und Zeit der letzten Runde, im Training nach bester Runde, nicht die Wertung des Spiels). Assetto hat keine Ergebnisse: die Konsole meldet kein Session-Ende. Nicht gegen echtes Discord getestet.
- Discord-Bot: stündliche Status-Übersicht (die alte wird gelöscht), „Panel aus“ beim sauberen Beenden, kostenlose Spiele von Epic und Steam in eigenem Kanal, neue Befehle `/gratis`, `/panel status`, `/<spiel> adresse`, `/minecraft backup`, `/minecraft whitelist`.
- Discord-Bot: „Befehlskanäle“ legen fest, in welchen Kanälen der Bot Befehle annimmt (leer: überall).
- Discord-Bot: Statusmeldungen (Server gestartet, gestoppt, abgestürzt) lassen sich in einen eigenen Kanal schicken, anders als der Befehlskanal. Einstellungen → Discord-Bot → Kanal-ID. Nicht gegen echtes Discord getestet.
- Discord-Bot: `discord.js` wird bei Installation und Update als optionale Abhängigkeit mit installiert, und der Schalter `MXB_DISCORD_BOT=1` entfällt. Der Bot bleibt aus, bis du ihn in den Einstellungen mit Token einschaltest. `MXB_DISCORD_BOT=0` entfernt ihn ganz.
- Discord-Bot: jedes Spiel hat einen eigenen Befehl mit Unterbefehlen (`/mxbikes start`, `/assetto stop`, `/minecraft status` …). Neu: `/mxbikes session`, `/mxbikes kick`, `/mxbikes nachricht` und `/assetto runden`. Nicht gegen echtes Discord getestet.
- Logs: Schlüssel in JSON (`"token": "…"`), `Bearer`-Werte und `-pass`-Argumente werden geschwärzt.
- Dateien (Minecraft): Die Ordner `.import` und `.wiederherstellung` sind per Pfad nicht erreichbar. Unter Windows sind Namen wie `CON`, `datei:strom` und Namen mit Punkt am Ende gesperrt.

### Verbessert

- MX Bikes: Das Panel verbindet sich mit Live-Timing und Remote-Admin neu, wenn der Server 45 Sekunden nicht mehr antwortet. Vorher liefen Befehle danach ins Zeitlimit. Ein falsches Passwort füllt die Konsole nicht mehr alle 2 Sekunden.
- MX Bikes: „Session starten“ sagt „nicht prüfbar“, wenn keine Live-Daten da sind, statt „vom Server bestätigt“.
- Mods: MEGA- und Installer-Downloads haben ein Größenlimit. Ein Bike-Archiv mit Ordner `tracks` bricht nicht mehr ab, und „Foo2“ gilt nicht mehr als Player-Version von „Foo Server“.
- Assetto Corsa: Auch der RCON-Port wird geprüft (sonst der nächste freie). Ein „Stopp“ während der Portprüfung wirkt. Uploads und Löschen gehen nur bei gestopptem Server, ein Auto aus der Startliste lässt sich nicht löschen. „Speichern“ im Rennen-Formular behält GUID, Ballast, Team und Fahrername.
- Assetto Corsa: Vor dem Start prüft das Panel, ob UDP/TCP 9600 und HTTP 8081 frei sind, und nennt sonst den belegten Port samt Befehl zum Finden (`sudo ss -tulpn`). Vorher stürzte der Server mit „address already in use“ ab und das Panel meldete nur „beendet (Code 0)“.

### Behoben

- MX Bikes: Der Beitritts-Hinweis nannte einen „Direkt verbinden“-Knopf, den das Spiel nicht hat. Jetzt steht dort die Steam-Startoption `-directconnect IP:Port` mit dem Port des playit-Tunnels und dem Befehl `nslookup`, um die IP zu finden (das Spiel nimmt dort keinen Namen und kein Beitrittspasswort).
- playit.gg: Ein Tunnel ohne Spieltyp (MX Bikes) wird mit einer Beschreibung neu angelegt, wenn playit ihn mit `TunnelTypeRequiresDescription` ablehnt. Das Format stammt aus öffentlichen playit-Clients und ist nicht gegen playit selbst geprüft.
- MX Bikes: Zeichen außerhalb von Latin-1 (€, ł, Emojis) in Servername und Passwort wurden zu falschen Buchstaben. Jetzt steht dort „?“. „Alles einrichten“ überschreibt ein gesetztes Passwort nicht mehr mit einem leeren Feld.
- MX Bikes: Der Knopf „Beitreten.bat“ erscheint nur noch mit playit. Admin-Aktionen wie `constructor` werden abgelehnt. Die Live-Seite scrollt am Handy nicht mehr waagerecht.
- Assetto Corsa: Spiel und HTTP (Content Manager) laufen bei playit jetzt in einem Tunnel mit zwei Ports (Spielport und Spielport + 1). Vorher bekamen sie zwei Tunnel mit verschiedenen IPs, der Beitritts-Link nannte nur eine, und Content Manager konnte die Server-Infos nicht abrufen. Alte Tunnel werden beim nächsten „Erreichbar machen“ ersetzt und die Ports ändern sich dabei. Das Format mit zwei Ports ist nicht gegen playit selbst geprüft.
- MX Bikes: Blockiert der Browser die `Beitreten.bat` (oft bei einer Seite ohne https), zeigt „Verbindung prüfen“ denselben Steam-Link zum Kopieren.
- Panel: Nach „Jetzt aktualisieren“ steht „Update installiert“ in Grün, auch wenn die Seite danach neu lädt.
- Discord-Bot: Ein Fehler nach dem Anmelden lässt keine zweite Verbindung zurück, ein Gateway-Fehler bringt das Panel nicht mehr zum Absturz, langsame Befehle (Start, Stopp) werden rechtzeitig bestätigt, ein ungültiger Token wird nicht endlos neu versucht, und die Befehle gehen nicht mehr per Direktnachricht. Nicht gegen echtes Discord getestet.
- Panel: Ein Download mit kaputtem Weiterleitungs-Link konnte das Panel zum Absturz bringen. Das Assetto-Admin-Passwort stand im Konsolen-Log und ist dort nicht mehr.
- Panel: Schlägt `npm install` nach dem Update fehl, geht das Panel auf den alten Stand zurück (vorher blieb neuer Code mit alten Paketen liegen, und ein zweiter Versuch sah „nichts Neues“). Der Neustart nach einem Update kommt auch, wenn der Browser vorher geschlossen wurde. Ein einzelner unbehandelter Fehler (z. B. ein schreibgeschützter Ordner) stoppt das Panel nicht mehr und damit auch nicht alle Spielserver.
- Zeitplan: Eine Zeile mit nur Start oder nur Stopp hält „mit dem Rechner starten“ nicht mehr davon ab. Minecraft startet nicht mitten in einem Backup. Assetto meldet einen Stopp während der Portprüfung als abgebrochen statt als gestartet.
- Backups: Ein Fehler von `tar` zeigt keine Pfade mehr in Panel und Discord. Die Anzeige unten links bleibt auf dem Handy bei der roten Zeile „Achtung“, und Backup-Knöpfe sind während der Aktion gesperrt.
- MX Bikes: Fehlt Wine oder `xvfb-run`, steht das jetzt vor dem Start auf Deutsch da, und der Router wird dafür nicht mehr geöffnet. Den Port ändern geht nicht, solange er von playit.gg kommt (sonst kam der alte nach dem Ausschalten zurück). Schlägt beim Umstellen auf den Router eine Freigabe fehl, merkt sich das Panel die schon geöffneten, damit sie sich später schließen lassen.

## 2.1.0 (21.12.2026)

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

- Die Tests sind stabiler und räumen ihre Temp-Ordner auf. Sie nutzen keine festen Ports mehr.
- Die CPU-Anzeige der laufenden Spiele liest `/proc` höchstens alle 2 Sekunden, und der Zwischenspeicher für Mod-Prüfsummen ist begrenzt.
- Laufende Spielserver bekommen mehr Luft: Entpacken, Installieren und Backups laufen mit niedriger Priorität, Minecraft startet mit abgestimmten Java-Flags, Wine und AssettoServer mit eigenen Einstellungen. Dazu kommen Netzwerk-Einstellungen für Spielverkehr (abschaltbar mit `TUNE_NETWORK=0`).
- Live-Verbindung des Panels ohne Verzögerung durch Nagle.
- `install.sh`: Ein erneuter Lauf behält den bisherigen Panel-Port. `PANEL_PORT` muss eine Zahl sein.
- Panel-Update: Es nutzt „merge“ statt „pull“ und funktioniert damit auch mit losgelöstem HEAD. Fehlermeldungen zeigen die echte Git-Zeile.
- Die Minecraft-Einstellungen zeigen vor der Installation einen Hinweis statt einer leeren Seite.
- Die Versionswahl bricht bei der Snapshot-Checkbox nicht mehr um. Die Seitenleiste scrollt nicht mehr quer.
- Das PC-Programm für Assetto Corsa nennt seine Größe ehrlich und nutzt eine Dateiliste statt `tar --exclude`.
- Oberfläche: Der Zahnrad-Knopf verdeckt auf dem Handy keine Knöpfe mehr, kleine Knöpfe und Filter sind mindestens 32 Pixel hoch, und die Schalter auf „Welt & Regeln“ haben Namen für Screenreader. Die Seitenleiste streckt sich auf dem Handy nicht mehr über den Bildschirm, und die Konsole ist dort niedriger.
- Fehlermeldungen: Ein nacktes „Fehler 404“ heißt jetzt „Das Panel antwortet mit Fehler 404. Versuche es gleich noch einmal.“
- Das Server-Formular von MX Bikes schickt nur geänderte Felder. „Auf dem Server“ behält eine ungespeicherte Auswahl, wenn sich die Seite im Hintergrund aktualisiert.

### Behoben

- Welt & Regeln: Speichern schreibt nichts, wenn eine Regel abgelehnt wird. Regeln sind bei gestopptem Server ausgegraut.
- Ein unterbrochener Austausch der Spieldateien (`game-alt`, `game-neu`) wird beim nächsten Start abgeschlossen.
- Mods: Eine beschädigte `mods.json` (leer, Text, Liste) bricht die Mod-Liste nicht mehr. „Alle aktualisieren“ bringt zwischenzeitlich entfernte Mods nicht zurück.
- ZIP mit mehreren Strecken: Nur Spieler-Versionen mit Server-Gegenstück werden ausgelassen. Dateien mit `._` am Anfang werden ignoriert.
- Live-Timing: Kaputte Pakete erzeugen keine Fahrer ohne Namen oder mit `NaN` mehr. Doppelte Schlüssel in der `ini` werden richtig behandelt.
- `install.sh` bricht nicht mehr ab, wenn der Panel-Ordner ein `%` enthält, kein Terminal da ist oder `hostname` fehlschlägt.
- Die Seite „Welt & Regeln“ ließ sich nicht per Adresse öffnen. Ihre Karten brechen nicht mehr mitten im Wort um.
- `POST /api/rotation` und `/api/bikes/allowed` melden bei falschem Eingabetyp „Erwartet wird eine Liste“ statt eines Programmfehlers.
- Die Seite für die Bot-Einstellungen fragt nur noch bei eingeschaltetem Schalter. Ein leeres Seitensymbol löste einen 404 aus.

### Sicherheit

- Alles seit 2.0.0 wurde noch einmal geprüft (Mod-Panel, ZIP-Annahme, Welt-Dateien, playit-Tunnel, Discord, Update). Es gab keinen ausnutzbaren Fund. Neue Tests prüfen, dass jede Route eine Anmeldung braucht, keine Geheimnisse in Antworten stehen und der Parser für Welt-Dateien mit bösen Eingaben klarkommt. Das Ergebnis steht in [docs/sicherheit.md](docs/sicherheit.md).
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
