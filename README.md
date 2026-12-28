# Server Management

Ein Web-Panel für eigene Spielserver auf einem Ubuntu-Rechner: MX Bikes, Minecraft (Fabric), Assetto Corsa und BeamMP (BeamNG.drive). Gedacht für ein paar Freunde, die zusammen spielen wollen, ohne einen Server zu mieten. Alles läuft im Browser und ist auf Deutsch.

![Server-Seite von MX Bikes im hellen Design](docs/screenshots/mxbikes-server.png)

| Minecraft | Assetto Corsa | Einstellungen |
|---|---|---|
| ![Minecraft-Übersicht](docs/screenshots/minecraft.png) | ![Autos und Strecken bei Assetto Corsa](docs/screenshots/assetto-corsa.png) | ![Leistung pro Spiel und Passwort](docs/screenshots/einstellungen.png) |

Was sich in welcher Version geändert hat, steht in [CHANGELOG.md](CHANGELOG.md).

## Was es kann

- Pro Spiel ein Knopf: „Alles einrichten“ lädt das Spiel, installiert es, macht es erreichbar und startet den Server.
- MX Bikes: Der Dedicated Server ist ein Windows-Programm, das Panel startet ihn mit Wine ohne Bildschirm. Strecken und Bikes von mxb-mods.com suchst du mit Bild und lädst sie mit einem Klick. Die Standardstrecken des Spiels kannst du direkt in die Rotation nehmen, die Bikes sind nach Klasse sortiert. Rotation, erlaubte Bike-Klassen, Wetter, Sessions (auch Quick Race und Warm-up) und Regeln (auch Overjump Crash, Reifensätze, Spurrillen und Wind) stellst du im Panel ein. Live-Timing zeigt, wer fährt. Unter „Ablauf“ wählst du nur freies Training oder Sessions mit Qualifikation und Rennen.
- Minecraft (Fabric): Die Version wählst du schon vor der Installation. Mods kommen von Modrinth. Das Panel erkennt Updates und aktualisiert auf Wunsch alle auf einmal. Eigene Mods lädst du als `.jar` oder als ZIP hoch. Die Seite „Welt & Regeln“ zeigt Spielregeln, Datapacks und Server-Einstellungen. Dazu kommen tägliche Backups, Whitelist, OP, Kicken und Bannen. Von Exaroton ziehst du Welt und Mod-Configs per ZIP um ([docs/exaroton-import.md](docs/exaroton-import.md)).
- Assetto Corsa mit [AssettoServer](https://github.com/compujuckel/AssettoServer). Ein kleines PC-Programm packt deine Autos und Strecken für den Server zusammen. Das Rennen stellst du im Panel zusammen. Mehr Plätze, als die Strecke Boxen hat, speichert es nicht.
- BeamMP, der Mehrspieler-Mod für BeamNG.drive. Karte, Spielerzahl und Autos pro Spieler stellst du im Panel ein, Mods suchst du im Panel (die Suche läuft von selbst weiter) und holst sie mit einem Klick von beamng.com, oder lädst sie als ZIP hoch, und deine Freunde bekommen sie beim Beitreten automatisch. Du brauchst einen kostenlosen AuthKey ([docs/spiele.md](docs/spiele.md#beammp-beamngdrive)).
- Erreichbar ohne Portfreigabe über [playit.gg](https://playit.gg) oder über den Router per UPnP. Bei playit wählst du den Standort, legst eigene Tunnel an (z. B. für Dynmap) und siehst Ping, Schwankung und Verluste. „Verbindung prüfen“ sagt in einem Satz, was klappt und was nicht.
- Konsole, Admin-Knöpfe, Neustart nach Absturz, Start beim Hochfahren und ein Zeitplan pro Spiel.
- „Problem melden“ (Zahnrad) schickt die Logs als Textdatei in deinen Discord-Kanal, dafür braucht es den Discord-Bot.
- CPU-Kerne pro Spiel begrenzen, bei Minecraft und Assetto Corsa auch den RAM. In der Seitenleiste stehen CPU, RAM und freier Platz, bei laufendem Spiel auch dessen Verbrauch, dazu Temperaturen von CPU, RAM, Platten, Mainboard und GPU, soweit die Maschine sie meldet (unter Windows über LibreHardwareMonitor).
- Verlauf der Auslastung als Diagramme, Panel-Passwort ändern, andere Geräte abmelden.
- Meldungen an einen Discord-Kanal per Webhook: [docs/benachrichtigungen.md](docs/benachrichtigungen.md).
- Tägliche Backups: Minecraft-Welt, bei MX Bikes, Assetto und BeamMP die Konfiguration (höchstens ein automatisches pro Tag). Download, Wiederherstellen und Löschen im Panel.
- Ein Discord-Bot, der erst mit Token in den Einstellungen anläuft ([docs/discord-bot.md](docs/discord-bot.md)): Befehle pro Spiel (bei MX Bikes und BeamMP auch Kicken und Nachrichten, bei BeamMP auch der Streckenwechsel), bei Assetto der Ping der Fahrer, Statusmeldungen (Start und Stopp verschwinden nach etwa zwei Stunden), ein Beitritts-Kanal mit einer Karte je Spiel und der aktuellen Adresse (bei MX Bikes auch der Beitritts-Link zum Kopieren) (der Bot braucht dort auch „Links einbetten“, für die ZeroTier-Datei „Dateien anhängen“), Rennergebnisse und Backup-Meldungen in eigenen Kanälen, kostenlose Spiele. Dazu die Installation als App auf dem Handy ([docs/app-aufs-handy.md](docs/app-aufs-handy.md)).

## Voraussetzungen

- Ubuntu mit systemd und apt, 64 Bit. Welche Ubuntu-Versionen laufen, ist noch nicht geprüft (siehe „Noch nicht geprüft“). Minecraft 26.x braucht Java 25, das nicht jede Ubuntu-Version als Paket hat.
- Internet für die Installation und die Spieldownloads.
- Ein normaler Benutzer mit sudo. Als root bricht `install.sh` ab.
- Platz: MX Bikes braucht etwa 6 GB. Minecraft und Assetto Corsa brauchen mehr, je nach Welt, Mods und Autos.
- Node.js 20 oder neuer. `install.sh` installiert es, falls es fehlt.

## Installation

Auf dem Ubuntu-Server im Terminal:

```bash
git clone https://github.com/PrimeBen/server-management.git
cd server-management
sudo bash install.sh
```

Das Skript installiert Wine, Xvfb, Java (21 und, wo es das Paket gibt, 25), Node.js, git und einen Entpacker. Es fragt nach einem Passwort mit mindestens 8 Zeichen und richtet den Dienst `mxb-panel` ein, der nach jedem Neustart des Rechners wieder hochfährt. Du kannst es später ohne Schaden noch einmal starten.

Einstellungen gibst du als Umgebungsvariable vor dem Skript mit, zum Beispiel `sudo PANEL_PORT=8096 bash install.sh`:

| Variable | Wirkung |
|---|---|
| `PANEL_PORT` | Port des Panels statt 8095. Ohne Angabe bleibt der Port der letzten Installation. |
| `TUNE_NETWORK=0` | Lässt die Netzwerk-Einstellungen (sysctl) aus. |
| `UPLOAD_MBIT=40` | Teilt den Upload auf: Spielverkehr zuerst, Mod-Downloads bekommen den Rest. Trag deinen gemessenen Upload in Mbit/s ein. `0` schaltet es wieder aus. |
| `ALLOW_ROOT=1` | Erlaubt den Betrieb als root. Nicht empfohlen. |

Danach im Browser `http://<server-ip>:8095` öffnen, anmelden, oben rechts das Spiel wählen und „Alles einrichten“ drücken. Klappt ein Schritt nicht, steht dort warum, und darunter gibt es die Schritte von Hand.

## Ports

| Port | Wofür | Firewall durch `install.sh` |
|---|---|---|
| 8095 TCP | Panel (http) | nur 10.x, 172.16–31.x und 192.168.x |
| 54210 UDP und TCP | MX Bikes | für alle |
| 25565 TCP | Minecraft | für alle |
| 9600 UDP und TCP, 8081 TCP | Assetto Corsa, HTTP-Port | für alle |
| 30814 UDP und TCP | BeamMP | für alle |

Live-Timing (54220) und Remote-Admin (54230) von MX Bikes schaltet das Panel selbst ein, sie müssen nirgends freigegeben werden. Die Regeln legt `install.sh` nur an, wenn `ufw` aktiv ist. Der Router braucht nur eine Weiterleitung, wenn du nicht über playit.gg gehst.

Das Panel läuft über http ohne Verschlüsselung und ist deshalb nicht fürs ganze Internet geöffnet. Über Tailscale: `sudo ufw allow in on tailscale0 to any port 8095 proto tcp`. Von überall, unverschlüsselt und nicht empfohlen: `sudo ufw allow 8095/tcp`.

## Aktualisieren

Im Panel unten rechts auf das Zahnrad, dort unter „Updates“ auf „Nach Updates suchen“. Das Panel zeigt den installierten Stand und die neuen Änderungen. „Jetzt aktualisieren“ lädt den neuen Stand von GitHub, installiert bei Bedarf neue Abhängigkeiten und startet das Panel neu. Laufende Spielserver gehen dabei aus, Minecraft speichert vorher die Welt. Sie starten von selbst wieder, wenn bei ihnen „Mit dem Server-Rechner starten“ eingeschaltet ist, sonst startest du sie von Hand. Angemeldet bleibst du dabei.

Hat ein Spiel im Zeitplan eine Zeile mit Start- und Stoppzeit, entscheidet beim Start des Panels (nach einem Update oder Neustart des Rechners) der Zeitplan statt „Mit dem Server-Rechner starten“: Das Spiel startet dann nur, wenn gerade eines seiner Zeitfenster läuft, und das auch bei ausgeschaltetem Schalter.

Von Hand, im Panel-Ordner:

```bash
git pull
sudo bash install.sh
```

Einstellungen, Spiele, Mods, Welten und das Passwort liegen in `data/` und bleiben erhalten.

Hast du das Panel als ZIP heruntergeladen, kann es sich nicht selbst aktualisieren. Mach den Ordner einmal zu einem git-Ordner, `data/` bleibt dabei erhalten. Die git-Befehle führst du als normaler Benutzer ohne sudo aus:

```bash
cd <panel-ordner>
sudo apt install git
git init -b main
git remote add origin https://github.com/PrimeBen/server-management.git
git fetch origin
git reset --hard origin/main
git branch -u origin/main
sudo bash install.sh
```

`git reset --hard` überschreibt eigene Änderungen an den Dateien des Panels.

## Daten und Backup

Alles, was zu deiner Installation gehört, liegt im Ordner `data/` neben dem Panel.

| Pfad in `data/` | Inhalt |
|---|---|
| `panel.json` | Einstellungen, Passwort-Hash, Discord-Webhook und -Token |
| `sessions.json`, `history.json` | angemeldete Geräte, Verlauf der Auslastung |
| `game/` | MX Bikes mit Strecken, Bikes und Ergebnissen |
| `wineprefix/` | Wine-Umgebung für MX Bikes |
| `games/minecraft/` | Server, Welt, Mods und `backups/` |
| `backups/mxbikes/` | Konfigurations-Backups von MX Bikes |
| `games/assetto/` | AssettoServer, Autos, Strecken, Rennen und `backups/` (Konfiguration) |
| `games/beammp/` | BeamMP-Server, Mods, Einstellungen mit AuthKey und `backups/` (Konfiguration) |
| `playit/` | playit-Agent und sein Schlüssel (`playit.toml`) |
| `cache/`, `tmp/` | Downloads und Zwischenstände, dürfen weg |

Für ein Backup stoppst du das Panel (`sudo systemctl stop mxb-panel`) und kopierst `data/` an einen sicheren Ort. Auf einem neuen Rechner klonst du das Panel, kopierst `data/` zurück und startest `install.sh`. `panel.json` enthält Geheimnisse, gib das Backup nicht weiter. Die täglichen Backups (Minecraft-Welt, Konfiguration von MX Bikes, Assetto und BeamMP) liegen ebenfalls in `data/` und helfen nicht gegen einen Plattenausfall.

## Deinstallieren

```bash
sudo bash uninstall.sh
```

Das Skript stoppt den Dienst `mxb-panel` und entfernt ihn. Die Firewall-Regeln und die Netzwerk-Einstellungen entfernt es nur, wenn du jeweils mit `j` antwortest. Den Panel-Ordner und `data/` löscht es nie. Willst du alles loswerden, sicherst du `data/` und löschst den Ordner von Hand. Wine, Java und Node.js bleiben installiert.

## Sicherheit

Das Panel schützt ein gemeinsames Passwort, und es läuft über http ohne Verschlüsselung. Im Heimnetz reicht das. Von außen erreichst du es sicher nur über Tailscale oder einen Reverse-Proxy mit HTTPS. Nach 5 falschen Anmeldungen von derselben Adresse ist sie 15 Minuten gesperrt. Die Einzelheiten stehen in [docs/sicherheit.md](docs/sicherheit.md), Meldewege in [SECURITY.md](SECURITY.md).

Einstellungen für den Dienst (`MXB_…`) trägst du mit `sudo systemctl edit mxb-panel` ein. Das öffnet eine Zusatzdatei, in die du `[Service]` und darunter z. B. `Environment=MXB_ALLOWED_HOSTS=panel.example.org` schreibst. Die Zusatzdatei überlebt ein erneutes `install.sh`, eine von Hand geänderte Dienstdatei nicht. Nach jeder Änderung (auch an `allowedHosts` in `data/panel.json`) startest du das Panel neu: `sudo systemctl restart mxb-panel`.

- Namen: Das Panel antwortet nur auf IP-Adressen, `localhost`, den Namen des Rechners, Namen ohne Punkt und Namen auf `.local`, `.lan`, `.home`, `.home.arpa`, `.fritz.box`, `.internal` und `.ts.net` (Tailscale). Einen eigenen Namen wie `panel.example.org` trägst du mit `MXB_ALLOWED_HOSTS` ein (mehrere mit Komma) oder in `data/panel.json` als `"allowedHosts": ["panel.example.org"]`.
- HTTPS-Proxy: Mit `MXB_TRUST_PROXY=1` bekommt das Login-Cookie das Merkmal `Secure`. Der Proxy muss `X-Forwarded-Proto` setzen. Mit nginx: `proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme;`. Der öffentliche Name muss in `MXB_ALLOWED_HOSTS` stehen. Hinter einem Proxy sieht das Panel nur dessen Adresse, die Sperre nach Fehlversuchen gilt dann für alle zusammen.
- Update-Quelle: Das Panel aktualisiert sich nur von `https://github.com/PrimeBen/server-management.git`. Bei einem Fork setzt du `MXB_UPDATE_REPO=<adresse>`.
- Der Discord-Bot ist mit dem Panel installiert und bleibt aus, bis du ihn in den Einstellungen mit Token einschaltest. Mit `MXB_DISCORD_BOT=0` ist er ganz entfernt.

## Befehle

```bash
systemctl status mxb-panel        # läuft das Panel?
journalctl -u mxb-panel -n 100    # die letzten 100 Zeilen des Panel-Logs
journalctl -u mxb-panel -f        # Log live mitlesen
sudo systemctl restart mxb-panel  # Panel neu starten
```

Ein Neustart des Panels beendet auch die laufenden Spielserver. Minecraft speichert dabei die Welt. Mit „Mit dem Server-Rechner starten“ kommen sie danach wieder, bei einem Zeitplan gilt stattdessen dieser (siehe „Aktualisieren“).

Passwort ändern, im Panel-Ordner. Das laufende Panel kennt das neue Passwort erst nach einem Neustart, deshalb so:

```bash
sudo systemctl stop mxb-panel
npm run set-password              # fragt nach, mindestens 8 Zeichen
sudo systemctl start mxb-panel
```

Für Skripte geht `PANEL_PASSWORD=... npm run set-password`. Ein Passwort direkt als Argument sieht jeder Benutzer des Rechners, solange der Befehl läuft.

## Fehlersuche

Das Log des Panels liest du mit `journalctl -u mxb-panel -n 100`. Die Ausgabe eines Spiels steht im Panel bei dem Spiel unter „Konsole“.

„Der Name … ist für dieses Panel nicht freigegeben“ (eine Textseite, HTTP 421): Du rufst das Panel unter einem Namen auf, den es nicht kennt. Öffne es über die IP-Adresse oder trag den Namen ein, wie unter „Sicherheit“ beschrieben.

„Zu viele Fehlversuche. Versuch es in … Minuten noch mal.“: Die Sperre gilt je Adresse und läuft nach 15 Minuten ab. Ein Neustart des Panels hebt sie sofort auf. Zusätzlich gilt eine Grenze von 50 Fehlversuchen pro Stunde für alle Adressen zusammen, auch die fällt beim Neustart weg.

„Dieses Panel wurde nicht per git installiert, deshalb kann es sich nicht selbst aktualisieren.“: Du hast das Panel als ZIP entpackt. Die Befehle zum Umstellen stehen unter „Aktualisieren“ und in der Meldung selbst.

„Der Panel-Ordner gehört einem anderen Benutzer …“: Führe im Panel-Ordner `sudo bash install.sh` aus, das stellt die Rechte wieder her.

„Der playit-Agent ist noch nicht mit playit.gg verbunden.“: Der Agent braucht nach dem Einrichten manchmal ein bis zwei Minuten, bis playit.gg ihn als online kennt. Das Panel wartet selbst bis zu etwa zwei Minuten. Kommt die Meldung trotzdem, warte kurz und klick noch einmal auf „Über playit.gg“.

Der MX-Bikes-Server startet nicht: Schau in der Konsole unter „Server“ nach. Steht dort „Wine ist nicht installiert“, starte `sudo bash install.sh` noch einmal. Sonst steht dort die Meldung von Wine. Auf der Seite „Einrichtung“ kannst du die Wine-Umgebung neu einrichten lassen. Ob der Server unter Wine läuft, ist noch nicht auf einem echten Server geprüft.

„Port … ist schon belegt“ bei der Installation: Ein anderes Programm nutzt den Port. Nimm einen anderen, z. B. `sudo PANEL_PORT=8096 bash install.sh`.

„Entpacken fehlgeschlagen: kein Speicherplatz mehr frei“ oder „so viel Platz ist nicht frei“: Die Platte ist voll. Räum auf, bevor du es noch einmal versuchst.

Fehlt der Befehl `taskset` (Paket `util-linux`), steht ein Hinweis in der Konsole, und der Server läuft ohne CPU-Begrenzung.

## MX Bikes im Detail

- Das Panel lädt die Vollversion von [mx-bikes.com](https://mx-bikes.com/) selbst. Klappt das nicht, lädst du den Installationsordner von einem Windows-PC als ZIP hoch (die Steam-Version geht nicht).
- Port 54210 muss offen sein, für UDP und zur Sicherheit auch für TCP. Hinter einem Heimrouter legt das Panel die Weiterleitung per UPnP selbst an und erneuert sie täglich und bei jedem Start. Erlaubt der Router das nicht (die FRITZ!Box verlangt eine Freigabe pro Gerät), zeigt das Panel eine Anleitung für FRITZ!Box, Telekom Speedport, TP-Link und andere. Für einen anderen Port zeigt es den passenden `ufw`-Befehl.
- Hinter playit.gg zeigt die Serverliste im Spiel eine Adresse, die nicht erreichbar ist. Dann hilft die Steam-Startoption `-directconnect IP:Port` (nur eine IP, kein Name, kein Passwort). Unter „Erreichbarkeit“ → „Verbindung prüfen“ lädst du dafür `Beitreten.bat` für deine Freunde herunter. Auf „Live“ macht der Knopf „Admin“ einen Fahrer zum Admin (`!admin #Nummer`), weil sich per `-directconnect` kein Admin-Passwort eingeben lässt. Das Panel merkt sich die GUID des Fahrers und gibt ihm bei jedem Beitritt wieder Admin, auch nach einem Bike-Wechsel (mit einem echten Server noch nicht getestet). Unter „Gemerkte Admins“ entfernst du ihn wieder.
- Wer mitfahren will, braucht dieselben Strecken und Bikes in der Spieler-Version im Ordner `Dokumente\PiBoSo\MX Bikes\mods`.
- Unter „Mods finden“ schaltest du zwischen Strecken und Bikes um. Von MediaFire, MEGA und direkten Links lädt das Panel selbst, entpackt und legt die Datei in den passenden Ordner (`mods/tracks/<kategorie>`, `mods/bikes`, `mods/tyres`). Bei Google Drive, anderen Hostern und Strecken aus dem MXB-Shop lädst du die Datei selbst herunter und gibst sie unter „Auf dem Server“ ab.
- Unter „Auf dem Server“ hakst du bis zu 10 Strecken an. Der Server fährt sie der Reihe nach und wechselt bei jedem Neustart zur nächsten. „Jetzt fahren“ setzt eine Strecke an den Anfang und startet den Server damit neu. Die erlaubten Bike-Klassen hakst du darüber an, mit den Namen aus dem Spiel. Mehrere gehen auch, ohne Haken sind alle erlaubt. Unter „Bikes verwalten“ und bei den Strecken steht auch „Update“ an einer Mod, wenn es auf mxb-mods.com eine neuere Version gibt.
- Unter „Live“ stehen Fahrer mit Runden und Zeiten, Kicken, Sperren, Nachrichten und die Ergebnisse jedes Events. Unter „Server“ speicherst du Einstellungen als Profil und legst den Zeitplan an.

## Weitere Spiele

Minecraft, Assetto Corsa und BeamMP haben jeweils eigenen Start und Stopp, eine Konsole, Einstellungen und Inhalte. Mehrere Server laufen gleichzeitig, solange sie verschiedene Ports haben. Java-Versionen, Mods und den Weg der Autos und Strecken zum Server beschreibt [docs/spiele.md](docs/spiele.md).

## Erreichbar machen: playit.gg oder Router

Bei jedem Spiel gibt es den Block „Erreichbarkeit“. Dort wählst du „Über playit.gg“ oder „Über den Router“, das Panel merkt sich die Wahl für jedes Spiel einzeln. Über playit.gg klickst du einmal auf „Mit playit.gg verbinden“, öffnest den Link und bestätigst im kostenlosen playit-Konto. Danach legt das Panel die Tunnel selbst an und zeigt die Adresse für das Spiel. Geht der playit-Agent aus, startet das Panel ihn selbst wieder (erst dreimal schnell, dann alle 5 Minuten). Alle 10 Minuten prüft es die Tunnel und meldet, wenn einer fehlt. Das klappt auch ohne Portfreigabe und ohne eigene IPv4-Adresse. Kostenlos gehen MX Bikes (UDP) und Minecraft. Assetto Corsa und BeamMP brauchen TCP, das gibt es bei playit nur mit Premium. Die Alternative ist der Router, per UPnP oder von Hand mit der Anleitung im Panel.

Hinter playit erscheinen MX Bikes und Assetto Corsa meist nicht korrekt in der Serverliste im Spiel, BeamMP bleibt dort privat. Verbindet euch direkt über die angezeigte Adresse.

Nur bei MX Bikes gibt es dort auch „Über ZeroTier“, ein virtuelles LAN ohne Portfreigabe. Das Panel zeigt den Befehl, den man einmal mit sudo auf dem Server-Rechner ausführt, und erkennt die Adresse danach selbst. Jeder Mitfahrer braucht ZeroTier auch, playit.gg ist dann für MX Bikes aus. Die Adresse steht dann auch im Beitritts-Link, in „Beitreten.bat“ und im Discord-Bot. Für die Liste im Spiel („Race“ → „Local“) gibt es im Panel die Datei „ZeroTier-Vorrang.bat“, die der Bot auch an die Beitritts-Nachricht hängt: Sie gibt ZeroTier auf dem Windows-PC Vorrang (fragt nach Admin-Rechten), startet MX Bikes und stellt danach zurück. Wer freigeschaltet ist, erreicht den ganzen Server-Rechner. Dass der Server mit diesem Vorrang unter „Local“ erscheint, ist an einem PC geprüft; Mitfahrer von außen noch nicht.

## Noch nicht geprüft

Entwickelt wurde auf Windows, getestet mit Attrappen. Auf einem echten Ubuntu-Server liefen bisher das Update im Panel, der Start von MX Bikes mit Session-Wechsel, Assetto Corsa mit einem Mitfahrer und der Discord-Bot mit Backup. Die Tests liefen dort einmal mit 2.4.0 (3 Fehler, in 2.4.1 korrigiert, noch nicht nachgeprüft). Noch offen:

- Verbindungsabbrüche bei Assetto Corsa hinter playit.gg: Der playit-Agent schließt stille TCP-Verbindungen. Die Korrektur (`EnableWeatherFx` ist hinter playit aus, damit ohne Regen und weiche Wetterwechsel) ist noch nicht auf dem echten Server geprüft.
- BeamMP: Beitreten hat auf dem echten Server geklappt. Einstellungen und Protokoll stammen aus dem Quellcode von BeamMP 3.9.3, sonst ist mit Attrappen getestet. Offen ist, ob playit.gg Spieler trennt, die länger als 60 Sekunden an einer Karte laden.
- Ob der MX-Bikes-Server den Mod-Ordner aus `mxbikes.ini` liest, ist offen. Einen Schalter „Mods an“ gibt es in der Datei nicht.
- Der Beitritts-Kanal und `/ping` des Discord-Bots gegen echtes Discord und einen echten Assetto-Server.
- Die Reparaturen aus 2.6.2 unter Linux: Schutz vor einem zweiten Panel-Start, Firewall-Erkennung und Passwort-Eingabe in `install.sh`.
- Live-Timing und Remote-Admin sind gegen einen nachgebauten Server geprüft, nicht gegen den echten.
- playit.gg hat keine offizielle Schnittstelle. Das Panel nutzt die des Agents und ist nur gegen einen nachgebauten Server getestet, nicht mit einem echten Konto.
- Minecraft ist bis zur Installation getestet, ein echter Start auf Linux steht aus. Auch die schnellen Backups (zstd) und die gleichzeitigen Mod-Updates sind unter Linux noch nicht geprüft.
- Die neuen MX-Bikes-Einstellungen aus 3.0.0 (Sessions, Reifensätze, Wartezeit nach Sturz) sind nicht im Spiel ausprobiert.
- Die Netzwerk-Einstellungen und das Tuning laufender Server ([docs/laufzeit.md](docs/laufzeit.md)), die Dateiformate von Minecraft 26.x ([docs/minecraft-einstellungen.md](docs/minecraft-einstellungen.md)) und Teile des Discord-Bots (Statuskarten, getrennter Backup-Kanal, Rennergebnisse) gegen echtes Discord.
- Die Temperaturen (Linux: sysfs und `nvidia-smi`, Windows: LibreHardwareMonitor), `GAME_PRIORITY=1`, die Konfigurations-Backups und die Meldungen im Ergebnis- und Backup-Kanal sind nur mit Attrappen getestet.

## Entwicklung

```bash
npm install
npm test      # alle Tests in test/ (node:test, nur lokale Fake-Server)
npm start     # Panel auf http://localhost:8095 (vorher: npm run set-password)
```

Gemessene Zeiten stehen in [docs/leistung.md](docs/leistung.md).
