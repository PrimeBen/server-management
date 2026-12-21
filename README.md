# Server Management

Ein Web-Panel für eigene Spielserver auf einem Ubuntu-Rechner: **MX Bikes**, **Minecraft (Fabric)** und **Assetto Corsa**. Gedacht für ein paar Freunde, die zusammen spielen wollen, ohne einen Server zu mieten. Alles läuft im Browser und ist auf Deutsch.

![Server-Seite von MX Bikes im hellen Design](docs/screenshots/mxbikes-server.png)

## Was es kann

- **Ein Knopf pro Spiel.** „Alles einrichten“ lädt das Spiel, installiert es, macht es erreichbar und startet den Server.
- **MX Bikes unter Linux.** Der Dedicated Server ist ein Windows-Programm. Das Panel startet ihn mit Wine, ohne Bildschirm.
- **Strecken und Bikes von mxb-mods.com** mit Bild durchsuchen und mit einem Klick auf den Server laden. Rotation, erlaubte Bikes, Wetter und Regeln stellst du im Panel ein.
- **Minecraft-Mods von Modrinth** mit einem Klick, tägliche Backups, Whitelist, OP, Kicken und Bannen.
- **Assetto Corsa** mit [AssettoServer](https://github.com/compujuckel/AssettoServer). Ein kleines PC-Programm packt deine Autos und Strecken für den Server zusammen, das Rennen stellst du im Panel zusammen.
- **Erreichbar ohne Portfreigabe** über [playit.gg](https://playit.gg), oder über den Router per UPnP mit Anleitung für gängige Router.
- **Live-Timing, Konsole und Admin-Knöpfe** für laufende Server.
- **Automatik:** Neustart nach Absturz, Start beim Hochfahren, Zeitplan pro Spiel.
- **CPU-Kerne und RAM pro Spiel** begrenzen, Panel-Passwort ändern, alle anderen Geräte abmelden.

| Minecraft | Assetto Corsa | Einstellungen |
|---|---|---|
| ![Minecraft-Übersicht](docs/screenshots/minecraft.png) | ![Autos und Strecken bei Assetto Corsa](docs/screenshots/assetto-corsa.png) | ![Leistung pro Spiel und Passwort](docs/screenshots/einstellungen.png) |

## Installation

Auf dem Ubuntu-Server im Terminal:

```bash
git clone https://github.com/PrimeBen/server-management.git
cd server-management
sudo bash install.sh
```

Das Skript installiert Wine, Xvfb, Java, Node.js, git und einen Entpacker. Es fragt nach einem Passwort für das Panel und richtet den Dienst `mxb-panel` ein, der nach jedem Neustart des Rechners wieder hochfährt.

Ist die Firewall `ufw` aktiv, öffnet das Skript den Panel-Port 8095 nur fürs Heimnetz (10.x, 172.16–31.x, 192.168.x). Das Panel läuft über http ohne Verschlüsselung, deshalb ist es nicht fürs ganze Internet freigegeben. Über Tailscale freigeben: `sudo ufw allow in on tailscale0 to any port 8095 proto tcp`. Von überall: `sudo ufw allow 8095/tcp`.

Danach im Browser `http://<server-ip>:8095` öffnen, anmelden, oben rechts das Spiel wählen und auf **Alles einrichten** drücken. Klappt ein Schritt nicht, steht dort warum, und darunter gibt es die Schritte von Hand.

## Aktualisieren

Im Panel unten rechts auf das Zahnrad, dann unter **Updates** auf „Nach Updates suchen“. Das Panel zeigt den installierten Stand und die neuen Änderungen. „Jetzt aktualisieren“ lädt den neuen Stand von GitHub, installiert bei Bedarf neue Abhängigkeiten und startet das Panel neu. Laufende Spielserver gehen dabei aus, Minecraft speichert vorher die Welt. Wieder an gehen sie von selbst, wenn bei ihnen „Mit dem Server-Rechner starten“ eingeschaltet ist, sonst startest du sie von Hand. Danach meldest du dich neu an.

Von Hand geht es im Panel-Ordner so:

```bash
git pull
sudo bash install.sh
```

Einstellungen, Spiele, Mods, Welten und das Passwort liegen in `data/` und bleiben dabei erhalten.

Hast du das Panel als ZIP heruntergeladen statt mit `git clone`, kann es sich nicht selbst aktualisieren. Mach den Ordner einmal zu einem git-Ordner, `data/` bleibt dabei erhalten. Die git-Befehle als normaler Benutzer ohne sudo ausführen, `install.sh` startet das Panel am Ende mit dem neuen Stand neu:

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

## MX Bikes: was ihr braucht

- Etwa 6 GB freien Speicher. Das Panel lädt die Vollversion von [mx-bikes.com](https://mx-bikes.com/) selbst. Klappt das nicht, kannst du den Installationsordner von einem Windows-PC als ZIP hochladen (die Steam-Version geht nicht).
- Port 54210 muss offen sein, für UDP und zur Sicherheit auch für TCP. Wenn `ufw` aktiv ist, öffnet `install.sh` den Port selbst. Steht der Server zu Hause hinter einem Router, versucht das Panel die Weiterleitung per UPnP selbst anzulegen und erneuert sie bei jedem Start. Erlaubt der Router das nicht (bei der FRITZ!Box muss man es pro Gerät erlauben), zeigt das Panel eine Anleitung für FRITZ!Box, Telekom Speedport, TP-Link und andere.
- Wer mitfahren will, braucht dieselben Strecken und Bikes in der Spieler-Version im eigenen Ordner `Dokumente\PiBoSo\MX Bikes\mods`.

## Strecken und Bikes

Unter „Mods finden“ (umschaltbar zwischen Strecken und Bikes) siehst du die Mods von mxb-mods.com mit Bild und Typ. Ein Klick auf eine Mod zeigt ihre Download-Links, eine Server-Version steht dabei oben.

Von MediaFire, MEGA und direkten Links lädt das Panel selbst herunter, entpackt die Datei und legt sie in den passenden Ordner (`mods/tracks/<kategorie>`, `mods/bikes`, `mods/tyres`). Bei Google Drive, anderen Hostern und Strecken aus dem MXB-Shop lädst du die Datei selbst herunter und lädst sie unter „Auf dem Server“ hoch.

Unter „Auf dem Server“ hakst du bis zu 10 Strecken an. Der Server fährt sie in dieser Reihenfolge und wechselt bei jedem Neustart zur nächsten. Darunter legst du fest, welche Bikes erlaubt sind.

## Während der Server läuft

- **Live** zeigt, wer gerade fährt, mit Runden, letzter und bester Rundenzeit. Von dort aus kannst du Fahrer kicken oder sperren, eine Session starten, die Strecke zurücksetzen und allen eine Nachricht schicken.
- Unter **Live** stehen darunter auch die Ergebnisse, die der Server nach jedem Event speichert.
- Unter **Server** speicherst du Einstellungen als Profil (z. B. „Supercross-Abend“) und legst einen Zeitplan an, wann der Server startet und stoppt. Von selbst startet er außerdem nach einem Absturz und beim Hochfahren des Server-Rechners, wenn das unter „Automatik“ eingeschaltet ist, und mit „Alles einrichten“.
- Links unten stehen CPU, Arbeitsspeicher und freier Speicherplatz des Servers. Dort schaltest du auch auf das dunkle Design um.
- Unter **Auf dem Server** steht „Update“ an einer Mod, wenn es auf mxb-mods.com eine neuere Version gibt.

Für Live-Anzeige und Admin-Knöpfe schaltet das Panel beim Start das Live-Timing (Port 54220) und den Remote-Admin (Port 54230) des Servers ein, beide mit eigenen Passwörtern. Diese Ports musst du nicht im Router freigeben.

## Weitere Spiele

Oben rechts schaltest du zwischen **MX Bikes**, **Minecraft** und **Assetto Corsa** um. Jedes Spiel hat eigenen Start/Stopp, eine Konsole, Einstellungen und Inhalte. Mehrere Server können gleichzeitig laufen, solange sie verschiedene Ports haben.

- **Minecraft (Java, Fabric):** „Minecraft installieren“ lädt den Fabric-Server und Fabric API. Unter „Mods“ suchst du Mods auf Modrinth und installierst sie mit einem Klick, benötigte Zusatz-Mods kommen automatisch mit. Jeder Spieler braucht dieselben Mods (mit Fabric) auf seinem PC. Minecraft 26.x braucht Java 25 (installiert `install.sh`).
- **Assetto Corsa:** Das Panel nutzt [AssettoServer](https://github.com/compujuckel/AssettoServer) und lädt es selbst. Strecke, Autos und Einstellungen stellst du im **Content Manager** zusammen: beim Server-Preset Pfeil neben „Pack“ → Optionen: Ziel „Linux (64-bit)“, „Include executable“ aus, „Server details“ nicht „Via ID in name“. Die `.tar.gz` lädst du unter „Autos & Strecken“ hoch. Freunde verbinden sich im Content Manager direkt per IP und HTTP-Port. Am einfachsten: unter „Autos & Strecken“ das PC-Programm (`ac-server-inhalt.cmd`) herunterladen und auf dem Windows-PC doppelklicken. Es findet Assetto Corsa über Steam und packt von allen Autos und Strecken (original und Mods) nur die Server-Dateien in eine ZIP auf dem Desktop (ohne Grafik und Sound, je nach Mods ein paar MB bis einige hundert MB), die du hochlädst. „Einrichten und starten“ legt dann automatisch ein erstes Rennen fest, und „Verbindung prüfen“ liefert einen Beitritts-Link für den Content Manager samt Liste der benötigten Mods. Einzelne Auto- und Strecken-Mods (z. B. von assettoworld.com, selbst heruntergeladen) lädst du dort auch hoch. Strecke und Autos fürs Rennen wählst du dann direkt im Panel unter „Rennen“, ganz ohne Content Manager. Jeder Mitspieler braucht dieselben Mods in seinem Assetto Corsa.

## Automatik

- **Ein Knopf pro Spiel:** MX Bikes „Alles einrichten“ lädt das Spiel, installiert gleich eine erste Strecke, gibt den Port frei und startet den Server. Bei Minecraft und Assetto Corsa macht „Alles einrichten und starten“ dasselbe: installieren, über playit.gg (oder ersatzweise Router) erreichbar machen, starten.
- **Automatik je Spiel** (MX Bikes unter „Server“, sonst unter „Übersicht“): nach einem Absturz neu starten (höchstens 3-mal in 10 Minuten) und mit dem Server-Rechner starten.
- **Zeitplan** (unter MX Bikes → Server → Zeitplan) gilt jetzt pro Zeile für ein wählbares Spiel.
- **Minecraft-Backups:** jeden Tag ab 4 Uhr automatisch, die letzten 10 bleiben. Herunterladen und Wiederherstellen unter „Backups“.
- **Minecraft-Spieler:** Whitelist, OP, Kicken und Bannen per Klick (der Server muss dafür laufen).
- **Verbindung prüfen:** im Block „Erreichbarkeit“. Zeigt, was klappt und was nicht, und einen Text mit Adresse und Passwort zum Weiterschicken.

## Discord-Benachrichtigungen

Das Panel kann kurze Meldungen in einen Discord-Kanal schicken: Server gestartet, gestoppt, abgestürzt (mit Neustartversuch), aufgegeben nach 3 Abstürzen, neue Spielversion verfügbar und Probleme mit dem playit-Agent. Meldungen, wenn ein Fahrer beitritt oder geht, gibt es nur für MX Bikes (nur dort kennt das Panel die Fahrerliste). Welche Meldungen kommen, stellst du unter Einstellungen → Benachrichtigungen ein; Standard sind Start, Stopp, Absturz und Aufgegeben.

Einrichten: in Discord Servereinstellungen → Integrationen → Webhooks → Neuer Webhook, Kanal wählen, URL kopieren und im Panel einfügen. Mit „Test senden“ prüfst du sie. Wer die URL kennt, kann in den Kanal schreiben: gib sie nicht weiter. Das Panel zeigt sie nach dem Speichern nie wieder an, nur die letzten 4 Zeichen. Es akzeptiert nur Adressen von discord.com.

Nie in den Meldungen: IP-Adressen, Passwörter, die Panel-Adresse, Zugangsdaten und Dateipfade. Erwähnungen (@everyone, @here) sind ausgeschaltet. Ist kein Webhook gespeichert, sendet das Panel nichts. Schlägt das Senden fehl, steht eine Zeile im Panel-Log; Start und Stopp der Server bleiben davon unberührt.

## Erreichbar machen: playit.gg oder Router

Bei jedem Spiel gibt es den Block „Erreichbarkeit“:
- **Über playit.gg:** Einmal „Mit playit.gg verbinden“, den Link öffnen und im (kostenlosen) playit-Konto bestätigen. Danach legt das Panel die Tunnel selbst an und zeigt die Adresse, die ihr im Spiel eingebt. Das klappt auch ohne Portfreigabe und ohne eigene IPv4. Kostenlos gehen MX Bikes (UDP) und Minecraft. **Assetto Corsa braucht TCP, das gibt es bei playit nur mit Premium.**
- **Über den Router:** Portfreigabe per UPnP oder von Hand (Anleitung im Panel).

Hinter playit erscheinen MX Bikes und Assetto Corsa meist nicht korrekt in der Serverliste im Spiel. Verbindet euch direkt über die angezeigte Adresse.

## Nützliche Befehle

```bash
systemctl status mxb-panel       # läuft das Panel?
journalctl -u mxb-panel -f       # Logs des Panels
sudo systemctl restart mxb-panel # Panel neu starten
npm run set-password            # Panel-Passwort ändern (fragt nach, mindestens 8 Zeichen)
```

Das laufende Panel kennt das neue Passwort erst nach einem Neustart (bis dahin gilt noch das alte). Am besten so:

```bash
sudo systemctl stop mxb-panel
npm run set-password
sudo systemctl start mxb-panel
```

Das Passwort steht so nicht in der Prozessliste. Für Skripte geht `PANEL_PASSWORD=... npm run set-password`. Ein Passwort direkt als Argument (`npm run set-password -- <passwort>`) sieht jeder Benutzer des Rechners, solange der Befehl läuft.

Alle Daten (Spiel, Mods, Wine, Einstellungen) liegen im Ordner `data/`.

Ein Neustart des Panels (`systemctl restart mxb-panel`) beendet auch alle laufenden Spielserver. Minecraft speichert dabei die Welt. Danach startet „Mit dem Server-Rechner starten“ sie wieder.

Minecraft nimmt automatisch die passende Java-Version aus `/usr/lib/jvm`. Fehlt genau diese, nimmt es die nächst neuere (z. B. Java 21 für Minecraft 1.20.1).

## Sicherheit

Das Panel schützt ein gemeinsames Passwort, und es läuft über http ohne Verschlüsselung. Im Heimnetz reicht das, übers Internet nicht ohne Verschlüsselung davor (Tailscale oder ein Reverse-Proxy mit HTTPS). Die Einzelheiten stehen in `docs/sicherheit.md`.

Einstellungen für den Dienst (`MXB_…`) trägst du mit `sudo systemctl edit mxb-panel` ein (öffnet eine Zusatzdatei mit `[Service]` und `Environment=MXB_ALLOWED_HOSTS=panel.example.org`). Die überlebt ein erneutes `sudo bash install.sh`, eine von Hand geänderte Dienstdatei nicht. Nach jeder Änderung (auch an `allowedHosts` in `data/panel.json`): `sudo systemctl restart mxb-panel`.

- **Namen des Panels:** Das Panel antwortet nur auf IP-Adressen, `localhost`, den Namen des Rechners und Namen auf `.local`, `.lan`, `.fritz.box` und Tailscale-Namen (`….ts.net`). Rufst du es über einen eigenen Namen auf (z. B. `panel.example.org` hinter einem Reverse-Proxy), trag ihn ein: in der Umgebung des Dienstes `MXB_ALLOWED_HOSTS=panel.example.org` (mehrere mit Komma) oder in `data/panel.json` als `"allowedHosts": ["panel.example.org"]`.
- **HTTPS-Proxy:** Steht ein Proxy mit HTTPS davor, setz `MXB_TRUST_PROXY=1`, dann bekommt das Login-Cookie das Merkmal `Secure`. Der Proxy muss `X-Forwarded-Proto` setzen. Mit nginx: `proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme;`, und der öffentliche Name muss in `MXB_ALLOWED_HOSTS` stehen.
- **Update-Quelle:** Das Panel aktualisiert sich nur von `https://github.com/PrimeBen/server-management.git`. Ein Fork: `MXB_UPDATE_REPO=<adresse>`.

## Bekannte offene Punkte

- Ob der Server unter Wine startet, ist auf einem echten Ubuntu-Server noch nicht getestet. Wenn er nicht startet, steht der Grund in der Konsole unter „Server“.
- Einen Schalter „Mods an“ gibt es nicht. `mxbikes.ini` hat nur `[mods] folder=`. Das Panel trägt dort vor jedem Start seinen Mod-Ordner ein (unter Wine als `Z:\…`) und verlinkt zusätzlich `Dokumente\PiBoSo\MX Bikes\mods`. Ob der Server unter Wine diesen Eintrag liest, ist noch nicht auf einem echten Server getestet.
- Live-Timing und Remote-Admin folgen der Protokollbeschreibung von PiBoSo und sind gegen einen nachgebauten Server getestet, aber noch nicht gegen den echten.
- playit.gg hat keine offizielle Schnittstelle. Das Panel nutzt die, die auch der playit-Agent verwendet. Getestet ist das nur gegen einen nachgebauten Server, noch nicht mit einem echten Konto.
- Minecraft- und Assetto-Corsa-Server sind bisher nur bis zur Installation getestet, ein echter Start auf Linux steht noch aus.
- Das Update im Panel ist bisher nur mit Test-Repositories getestet, noch nicht als Dienst auf einem echten Server. Klappt es nicht, aktualisiere von Hand wie unter „Aktualisieren“ beschrieben.
- Für `allowed_bikes` nimmt das Panel den Dateinamen des Bikes. Weicht die interne ID davon ab, trag sie unter „Server“ in der Konfigurationsdatei von Hand ein.

## Discord-Bot (vorbereitet)

Ein Bot, mit dem Leute auf deinem Discord-Server per `/server status`, `/server start`, `/server stop` (mit Rückfrage), `/server restart` und `/spieler` die Spielserver steuern. Er ist fertig, aber ausgeschaltet: ohne `MXB_DISCORD_BOT=1` lädt das Panel ihn nicht und zeigt nichts davon. Die Anbindung an Discord ist noch **nicht** mit echtem Discord getestet. Einrichtung Schritt für Schritt, Sicherheit und Einschalten: [docs/discord-bot.md](docs/discord-bot.md).

## App aufs Handy (vorbereitet)

Das Panel lässt sich als App auf den Startbildschirm legen. Das ist ausgeschaltet und ändert nichts, solange du es nicht einschaltest:

1. In `public/index.html` den Block unter „PWA: zum Einschalten …“ einkommentieren.
2. Am Ende von `public/app.js` die Zeile mit `serviceWorker.register` einkommentieren.
3. Das Panel muss über HTTPS erreichbar sein (z. B. hinter einem Reverse-Proxy); nur auf `localhost` geht es auch ohne.

Der Service Worker legt nur die Oberfläche (Seite, Skript, Stil, Symbole) ab und lädt sie bevorzugt aus dem Netz. Anfragen an `/api/` landen nie im Zwischenspeicher. Die Symbole entstehen mit `node scripts/make-icons.mjs`.

## Entwicklung

```bash
npm install
npm test      # alle Tests in test/ (node:test, nur lokale Fake-Server)
npm start     # Panel auf http://localhost:8095 (vorher: npm run set-password -- test123)
```
