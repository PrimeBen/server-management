# Sicherheit

Stand dieser Prüfung: Zweig `sicher`. Die Tests wurden gegen den Stand vor dieser Prüfung (Commit 52c5d47, als Kopie in einem Temp-Ordner) laufen gelassen; was dort rot war, steht in der Spalte „Angriff nachgestellt“ als „ja“. Wo „nur Einheitentest“ steht, prüft der Test ein neues Modul und sagt über den alten Stand nichts. Wo „nein“ steht, wurde nichts nachgestellt. Die Tests liegen in `test/security.test.js`, `test/extract.test.js`, `test/ssrf.test.js`, `test/hardening.test.js` und einzelnen Ergänzungen in `test/assetto.test.js` und `test/update.test.js`. Die Tests starten das Panel als eigenen Prozess auf einem Zufallsport mit leerem Datenordner (`test/panel-harness.js`).

## Wer kann was

- Das Panel hat ein gemeinsames Passwort. Wer es kennt, darf alles: Spiele starten, Dateien hochladen, Befehle an die Spiele schicken, das Panel aktualisieren. Es gibt keine Rechte pro Benutzer.
- Angreifer, gegen die geschützt wird: jemand im Internet ohne Passwort (falls der Port offen ist), eine fremde Webseite im Browser des Admins (CSRF, DNS-Rebinding), Inhalte von Dritten (mxb-mods.com, Download-Links, Spielernamen, Archive aus dem Netz).
- Nicht geschützt wird gegen: jemanden mit dem Passwort, jemanden mit Zugriff auf den Rechner selbst, ein kompromittiertes GitHub-Konto des Projekts oder von Modrinth.

## Funde und Korrekturen

| Nr | Schwere | Wo | Angriff nachgestellt | Behoben |
|----|---------|----|----------------------|---------|
| 1 | hoch | `server/index.js` (kein Schutz gegen Webseiten fremder Herkunft) | ja: `text/plain`-Formular und `Sec-Fetch-Site: same-site` erreichten Routen wie `stop`, `update/run`, `playit/reset` | ja, `server/security.js` `csrf` |
| 2 | hoch | Host-Header wurde nicht geprüft (DNS-Rebinding) | ja: beliebiger Name wurde beantwortet | ja, Namensliste, 421 mit Anleitung |
| 3 | hoch | `server/download.js`: Download-Links aus fremdem HTML (`direct`) und Weiterleitungen gingen auch an `127.0.0.1`, `192.168.x`, `169.254.169.254` | ja | ja, `server/safeget.js` |
| 4 | hoch | `server/files.js` `extract`: Symlinks, Hardlinks, Pfade mit `..`, Archivbomben wurden entpackt | ja: Symlink im Archiv lag danach im Zielordner | ja |
| 5 | hoch | Uploads ohne Größengrenze, ohne Platzprüfung; `requestTimeout = 0` | ja: Upload mit `Content-Length: 3e9` wurde angenommen und blockierte | ja, Grenzen je Route, 413 |
| 6 | mittel | Fehlerseite von Express (Pfade, Stack) bei kaputtem JSON und bei Systemfehlern in Routen (`ENOENT` mit vollem Pfad, z. B. `POST /api/rotation` mit fehlendem Spielordner) | ja (beide Tests rot) | ja, allgemeine Meldung mit Kurz-ID, Details im Log |
| 7 | mittel | langsamer Anfragekörper ohne Frist (Slowloris, `requestTimeout = 0`) | nur Einheitentest (die Frist gab es nicht); am alten Panel als Ganzem nicht gemessen | ja, 30 s außer bei Uploads |
| 8 | mittel | beliebig viele SSE-Verbindungen | ja | ja, 20 |
| 9 | mittel | Minecraft-Mods: Download-Adresse und Prüfsumme kamen aus der Antwort, fehlte die Prüfsumme, wurde nichts geprüft | ja (auch: Download ohne Ende lief ohne Grenze weiter) | ja: nur Modrinth, Prüfsumme Pflicht (sha512 oder sha1) |
| 10 | mittel | Update: `git pull` von beliebigem `origin` | ja: umgebogener Remote (auch per `url.<…>.insteadOf`) wurde akzeptiert (der Vergleich der Schreibweisen ist ein Einheitentest) | ja, nur von der erwarteten Quelle |
| 11 | mittel | playit-Programm ohne Prüfsumme | ja (Stub von `fetch`, auf dem alten Stand rot) | ja: SHA-256 von GitHub, sonst wird die Prüfsumme geloggt |
| 12 | mittel | AssettoServer-Download: keine Host-Prüfung, keine Prüfsumme | ja | ja (Prüfsumme nur, wenn GitHub eine nennt) |
| 13 | mittel | Passwortwechsel ließ den Cookie des Browsers gleich | ja (eigener Test, rot: kein neues Cookie) | ja, neues Cookie |
| 14 | mittel | Dateien in `data/` mit Standardrechten (Passwort-Hash, Webhook, `sources.json`) | nein auf Windows, auf dem Server zu prüfen | ja: Ordner 0700, Dateien 0600 |
| 15 | niedrig | Links aus fremden Daten (`javascript:`) als `href` | nur Einheitentest (Funktion `safeUrl`, den Fund selbst zeigt die Quelltext-Prüfung: vorher kein Schutz) | ja, im Browser und beim Einlesen der Download-Links |
| 16 | niedrig | `set-password -- <passwort>` steht in der Prozessliste | – | ja: fragt nach, oder `PANEL_PASSWORD`; Argument bleibt möglich |
| 17 | niedrig | Passwort mindestens 6 Zeichen | – | jetzt 8 (neue Passwörter) |
| 18 | niedrig | Game-Port konnte der Panel-Port sein | ja (rot auf altem Stand) | ja |
| 19 | niedrig | GET-Anfragen von anderen Seiten (Update-Prüfung, Mod-Suche gehen nach draußen) | ja | ja, `Sec-Fetch-Site` auch bei GET unter `/api` |
| 20 | niedrig | Zeilenumbruch in Befehlen an Konsole und Remote-Admin | die Routen filterten schon, nur tiefer fehlte es (Test rot, aber über die Routen nicht erreichbar) | ja, zusätzlich in `proc.write` und im UDP-Paket |
| 21 | niedrig | Minecraft-Backup: Weltname mit `-` am Anfang als `tar`-Option | nein (nur lesend gefunden) | ja, `./` davor |
| 22 | niedrig | `npm install` beim Update führte Install-Skripte aus | – (keine Abhängigkeit hat welche) | ja, `--ignore-scripts` |

### Sicherheitsköpfe

Auf jeder Antwort: `Content-Security-Policy` (`default-src 'self'`, Skripte nur von `'self'` und dem Hash des Theme-Skripts in `index.html`, `style-src 'self' 'unsafe-inline'` weil Oberfläche und `app.js` `style="…"` verwenden, `img-src 'self' data: https:` weil die Mod-Bilder von mxb-mods.com und dem Modrinth-CDN kommen, `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'self'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`. Unter `/api/` zusätzlich `Cache-Control: no-store`. Die Ergebnisseiten (`/api/results/file`) bekommen `sandbox; frame-ancestors 'self'` und `SAMEORIGIN`, damit das Iframe im Panel weiter geht. Der Hash der Inline-Skripte wird beim Start aus `public/index.html` berechnet; ein zweites Inline-Skript muss in den Test (`headers:`) passen, sonst schlägt er fehl.

Weitere Änderungen ohne Fund im engeren Sinn: Das Anmelden nimmt nur Zeichenketten bis 1000 Zeichen an (ein JSON-Objekt oder eine Liste als Passwort ist kein Passwort), Fehlermeldungen in Jobs und Einrichtungsschritten gehen durch dieselbe Bereinigung wie die Routen, `install.sh` bricht ab, wenn es als root laufen würde (`ALLOW_ROOT=1` zum Übergehen).

## Problem melden

Zahnrad → „Problem melden“ braucht die Anmeldung. Der Discord-Bot schickt eine Textdatei mit der Konsole des Panels und des gewählten Spiels (oder aller Spiele) in den Backup-Kanal. Passwörter, Schlüssel, Tokens, `Bearer`-Werte und Discord-Webhook-URLs werden geschwärzt. Die Schwärzung kennt nur diese Muster: ein unbekanntes Geheimnis, Spielernamen und IP-Adressen bleiben stehen. Den Kanal sollten deshalb nur Leute sehen, denen du das zutraust.

## Geprüft, kein Fund

- Alle `/api`-Routen sind hinter der Anmeldung (Ausnahmen: `login`, `logout`, `me`). Der Test liest die Routen aus dem Quelltext, neue Routen sind also automatisch abgedeckt.
- Statische Dateien kommen nur aus `public/`; `data/`, `server/`, `.git` werden nicht ausgeliefert (Test).
- Passwortvergleich mit `timingSafeEqual`, `scrypt` asynchron, Cookie `HttpOnly; SameSite=Strict; Path=/; Max-Age`, 256 Bit Zufall, Sitzungen als SHA-256 auf der Platte, Abmelden und „andere abmelden“ gelten auf dem Server.
- Pfade: `removeMod`, Profile, Ergebnis-Dateien, Backups, Minecraft-Mods und Assetto-Inhalte prüfen `basename`, führenden Punkt und feste Ordner; kein Fund mit `..`, `%2e%2e`, Null-Byte oder Backslash.
- `server.properties`: `\` am Zeilenende und Zeilenumbrüche im MOTD gehen nicht durch (`escapeProp`, Test).
- Kein `shell: true`, kein `eval`, kein `new Function`, kein `Math.random` für Geheimnisse. `execFile`/`spawn` mit Argumentlisten.
- Browser: alle Werte aus Dateien, Spielen, Mods und Spielern gehen durch `esc()`; die übrigen Platzhalter in Vorlagen sind feste Texte oder Zahlen.
- Discord-Webhook: nur Schreiben, die Seite sieht die letzten 4 Zeichen; die Adresse wird gegen eine Liste geprüft (frühere Runde).
- Abhängigkeiten: `npm audit --omit=dev` meldet 0 Funde; `package-lock.json` ist eingecheckt, keine Abhängigkeit hat Install-Skripte. In der Git-Historie liegen keine Passwörter, Webhooks oder Schlüssel; `data/` steht in `.gitignore`.
- playit: der Schlüssel liegt in `playit.toml` mit 0600; der Status an die Oberfläche enthält keinen Schlüssel.

## Bewusst so gelassen

- Die Passwörter der Spiele (Server-, Admin-Passwort) stehen im Klartext in den Einstellungsfeldern und in der „Verbindung prüfen“-Vorlage. Das Panel zeigt sie nur dem angemeldeten Admin, der sie braucht.
- `img-src https:` ist weit offen. Die genauen Bild-Hosts von mxb-mods.com (WordPress, evtl. ein CDN) ließen sich hier nicht prüfen; eine zu enge Liste würde die Vorschaubilder wegnehmen.
- Fabric-Server-Jar: Fabric veröffentlicht keine Prüfsumme in der Meta-API; es gibt nur die Größen- und HTTPS-Grenze.
- Das AssettoServer-Release hat bei GitHub für `v0.0.54` keine Prüfsumme (`digest: null`). Ist eine da, wird sie geprüft, sonst nicht. Ähnlich bei playit: nennt die GitHub-API keine Prüfsumme (oder ist sie nicht erreichbar), wird das Programm installiert und der SHA-256 ins Log geschrieben.
- Zip-Größen in der Archivliste kommen aus dem Archiv selbst und können lügen. Dagegen überwacht das Entpacken den freien Platz und bricht ab, bevor die Platte voll ist (Reserve 512 MB). Ein Archiv, das mit wenig Platz noch passt, kann trotzdem Platz verbrauchen.
- AssettoServer-RCON lauscht laut Programm auf allen Schnittstellen und ist nur durch das Admin-Passwort geschützt. `install.sh` öffnet seinen Port nicht in der Firewall; im Heimnetz ist er trotzdem erreichbar.
- Anmeldeversuche: pro IP (IPv6 pro /64) und global begrenzt. Hinter einem Reverse-Proxy sieht das Panel nur die Proxy-Adresse.
- `scrypt` mit den Node-Voreinstellungen (N=16384). Eine Erhöhung würde bestehende Hashes ungültig machen und braucht eine Kennung im Hash; nicht jetzt.
- Die Dienstdatei gibt dem Panel keine eigenen `/tmp`- und Home-Ordner (`PrivateTmp`, `ProtectHome` fehlen), siehe unten.

## Restrisiken

- **Das Panel spricht http.** Passwort und Cookie gehen im Heimnetz unverschlüsselt über das Kabel oder WLAN. Wer mitliest (oder bei offenem Port aus dem Internet) bekommt das Passwort. Für den Zugriff von außen: Tailscale oder ein Reverse-Proxy mit HTTPS (dann `MXB_TRUST_PROXY=1` und `MXB_ALLOWED_HOSTS=<name>`).
- **ZeroTier:** Alle freigeschalteten Geräte im Netz erreichen den ganzen Server-Rechner, auch das Panel (http) und SSH. Nur Leute freischalten, denen du vertraust. Der angezeigte Befehl führt das Installationsskript von zerotier.com mit `sudo` aus, ohne Prüfsumme.
- **Ein gemeinsames Passwort**, keine Zwei-Faktor-Anmeldung, keine Benutzerrechte, keine Protokollierung, wer was getan hat.
- Wer das Passwort hat, kann über Mods, hochgeladene Archive und die Spielkonsolen Programme auf dem Server laufen lassen (Java-Mods, Wine). Das ist der Zweck des Panels.
- `Sec-Fetch-Site` und `Origin` schützen moderne Browser; sehr alte Browser ohne diese Köpfe sind nur durch `SameSite=Strict` und den JSON-Zwang geschützt.
- Die Host-Liste erlaubt jeden Namen ohne Punkt und Namen auf `.local`, `.lan`, `.home`, `.home.arpa`, `.fritz.box`, `.internal` und `.ts.net` (Tailscale). Wer eine Domain mit diesen Endungen im öffentlichen DNS betreibt, könnte Rebinding versuchen; die Endungen sind im öffentlichen DNS nicht vergeben.
- `git pull` holt Code von GitHub in den Ordner, aus dem das Panel läuft. Wer das GitHub-Konto des Projekts übernimmt, kann Code einspielen. Die Update-Seite zeigt vorher die Commit-Titel, der Neustart passiert erst nach dem Klick.

## Auf dem echten Server testen

Diese Punkte konnten hier (Windows, ohne Wine, Java, systemd) nicht ausprobiert werden:

1. **Host-Liste:** Panel über IP und über den Rechnernamen im Heimnetz öffnen. Geht ein eigener Name nicht, steht auf der Fehlerseite, was einzutragen ist (`MXB_ALLOWED_HOSTS` oder `allowedHosts` in `data/panel.json`).
2. **CSP:** Panel in Chrome und Firefox öffnen, Konsole auf Meldungen „Refused to …“ prüfen. Besonders: Mod-Bilder in „Mods finden“, Ergebnis-Seite im Iframe, Theme-Wechsel ohne Aufblitzen.
3. **systemd:** `NoNewPrivileges=true` und `ProtectSystem=full` stehen in der Dienstdatei, die `install.sh` neu schreibt (`sudo bash install.sh`). Danach prüfen: MX-Bikes-Server mit Wine startet, Minecraft startet, AssettoServer startet, Panel-Update läuft. Ich habe `PrivateTmp` und `ProtectHome` weggelassen, weil Wine und Xvfb Sockets unter `/tmp` anlegen und das Panel auch unter `/home` liegen kann.
4. **Dateirechte:** `ls -ld data; ls -l data/*.json` zeigt `drwx------` und `-rw-------`.
5. **Entpacken mit Symlinks:** `test/extract.test.js` überspringt den Test mit erlaubten Symlinks unter Windows; auf Linux läuft er mit. AssettoServer-Release und Minecraft-Backups werden mit `links: 'inside'` entpackt (Symlinks innerhalb des Ordners erlaubt). Ein Minecraft-Backup einer Welt mit Symlink nach draußen wird jetzt abgelehnt.
6. **Große Uploads:** Spiel-ZIP (Grenze 8 GB), Mod-Datei (2 GB), Assetto-Pack (12 GB), Minecraft-Mod (512 MB). Reicht das, oder muss eine Grenze hoch? Vor jedem Upload prüft das Panel zusätzlich, ob der Platz reicht.
7. **Download-Sperre:** Ein Mod-Download von einem Host, der im Heimnetz auf eine private Adresse zeigt (z. B. Split-DNS), wird abgelehnt.
8. **Update:** Zeigt `git remote get-url origin` im Panel-Ordner nicht auf `https://github.com/PrimeBen/server-management.git`, meldet das Panel das und zeigt den Befehl zum Umstellen. Für einen Fork: `MXB_UPDATE_REPO`.
9. **Passwort:** `npm run set-password` im Terminal fragt nach; über SSH-Skripte `PANEL_PASSWORD=… npm run set-password`.
10. **Reverse-Proxy mit HTTPS** (falls benutzt): `MXB_TRUST_PROXY=1` und `MXB_ALLOWED_HOSTS=<öffentlicher Name>` per `sudo systemctl edit mxb-panel`, im Proxy `proxy_set_header Host $host;` und `X-Forwarded-Proto`. Anmelden, Seite neu laden, Einstellung speichern: das Cookie muss `Secure` tragen, kein 403.
11. **Tailscale:** Panel über den MagicDNS-Namen (`….ts.net`) und über die 100.x-Adresse öffnen.
12. **root:** `install.sh` als reiner root-Benutzer bricht jetzt ab; mit `ALLOW_ROOT=1` geht es weiter.

## V2.1: erneute Prüfung

Geprüft wurde alles seit v2.0.0 (`git diff v2.0.0..HEAD`) und ob die Maßnahmen von oben noch greifen. Die Angriffe stehen als Tests in `test/sicherheit-v21.test.js` (Panel auf zufälligem Port mit eigenem Datenordner, nichts geht nach draußen).

**Was nachgestellt wurde, alles ohne Fund (kein Code geändert):**

- **Routen:** Alle `/api`-Routen werden aus dem Quelltext gelesen (über 100). Ohne Anmeldung antwortet jede mit 401 (außer Login, Logout, `me`), jede ändernde Route lehnt `Sec-Fetch-Site: cross-site`, einen fremden `Origin` und `text/plain` ab. Das gilt auch für die neuen Routen (Aufgaben löschen, Tunnel, Standort, Welt, Mods, Bot).
- **Geheimnisse:** Im Datenordner wurden Bot-Token, Webhook-URL und playit-Schlüssel abgelegt. Keine GET-Antwort, auch nicht die des Bots nach dem Speichern, und keine Zeile auf stderr enthält sie oder das Sitzungs-Cookie. `git log -p` und `npm audit --omit=dev` sind sauber, `package.json` und Lockfile sind seit v2.0.0 unverändert (keine neue Abhängigkeit; `discord.js` wird nur geladen, wenn es jemand selbst installiert).
- **Discord-Bot:** Er verbindet sich nur, wenn er in den Einstellungen eingeschaltet ist und einen Token hat. Mit `MXB_DISCORD_BOT=0` wird das Modul nicht geladen: die Routen antworten 404, es gibt keine Timer. `discord.js` ist eine optionale Abhängigkeit und wird erst geladen, wenn der Bot sich verbindet. Berechtigung: leere Listen heißen niemand, die Benutzer-ID kommt nur aus der Interaktion, der Stopp-Knopf gehört der Person, die ihn ausgelöst hat.
- **Welt & Regeln:** Der NBT-Leser lehnt zu tiefe Verschachtelung, riesige Längen, negative Längen und Gzip-Bomben (Grenze 64 MB) mit einem Fehler ab. Datapack-Namen mit `"`, Zeilenumbruch, `\` oder NUL werden abgelehnt (Muster plus Abgleich mit den Namen aus der Datei), Spielregeln nur aus der festen Liste mit Wert `true`/`false` oder Ganzzahl, `__proto__` und Zeilenumbrüche scheitern.
- **Mods:** Dateiname aus Modrinth und aus ZIPs läuft durch `safeFile` (`..`, `\`, Zeilenumbruch, Unicode werden zu `_`), Download-Adresse nur Modrinth über https mit Prüfsumme (unverändert), Bild-Adressen und Texte aus Modrinth gehen überall durch `esc()`, Versionsziel muss in Fabrics Liste stehen, Suche nimmt nur Kategorien und Sortierungen aus Listen. ZIP-Annahme geht über `files.extract` (Symlinks, `..`, Bomben, siehe Nr. 4).
- **Update:** `sameRepo` lehnt Zugangsdaten in der URL, fremde Ports, Zusätze (`.git/x`, `?`, `#`), `http://` und doppeltes `.git` ab; `merge --ff-only` statt `pull`, `npm install --ignore-scripts` bleibt.
- **playit, Betriebssystem:** Tunnelname `[A-Za-z0-9-]{1,24}`, Protokoll und Standort aus festen Listen, Panel-Port und SSH nicht freigebbar. Der Ping verbindet nur zu `api.playit.gg` und einem Host aus playits eigener Antwort. `/proc` wird nur über Ziffern-Ordner gelesen, die Prozess-ID kommt aus dem eigenen Kindprozess. `nice`/`ionice` bekommen feste Programmnamen, die Dateinamen stehen hinter `bsdtar`. Der sysctl-Block in `install.sh` schreibt feste Schlüssel, keine Eingabe.

**Restrisiken (neu):**

- Eigene playit-Tunnel dürfen jeden lokalen Port außer Panel und SSH ins Internet stellen (auch z. B. RCON, falls eingeschaltet). Das ist der Zweck der Funktion und nur mit dem Panel-Passwort möglich.
- Der Relay-Host für den Ping stammt aus playits Antwort bzw. `playit/state.json`; wer eine von beiden fälscht, kann nur Verbindungszeiten zu einem Hostnamen messen lassen.
- Der Discord-Bot zeigt Status und Fahrernamen standardmäßig jedem, der ihn in einem Server hat (`statusPublic`, abschaltbar). Ein öffentlicher Bot kann von anderen auf deren Server eingeladen werden: im Developer-Portal „Public Bot“ ausschalten. Ein Stopp-Knopf bleibt bis zum Ablauf der Nachricht gültig.
- Das PC-Programm `ac-server-inhalt.cmd` legt die Dateiliste fest unter `%TEMP%` ab (läuft nur auf dem eigenen PC).

**Auf dem echten Server testen:** mit `MXB_DISCORD_BOT=0` (`systemctl edit mxb-panel`) prüfen, dass `/api/discord-bot` 404 liefert; `ls -l data/panel.json*` zeigt `-rw-------`; ein Minecraft-Server mit einer Welt mit Leerzeichen im Datapack-Namen (`datapack disable "…"` in der Konsole); Update-Seite mit abweichendem `origin`.

## V2.2: neue Angriffsfläche

Geprüft wurden Backups, Temperaturen und die neuen Bot-Funktionen (Code-Durchsicht, Tests in `test/backups.test.js` und `test/fixes-review.test.js`). Nicht neu geprüft sind die Dateien-Seite und der Import (siehe oben).

- **Backup-Routen** (`/api/g/:id/backups*`): hinter Anmeldung und CSRF-Schutz wie alle `/api`-Routen. Der Name beim Herunterladen und Löschen muss ein vorhandener Dateiname `*.tar.gz` im Backup-Ordner sein. Beim Wiederherstellen wird in einen Temp-Ordner entpackt (Links nur innerhalb), nur Dateien aus einer festen Liste werden zurückgeschrieben (MX Bikes: `dedicated.ini` und `profiles/NAME.ini`, Assetto: Dateien direkt in `cfg/`), jede über Temp-Datei und Umbenennen. Vorher wird der jetzige Stand gesichert. `panel.json` ist nie dabei. Fehler aus `tar` zeigen keine Pfade.
- **Konfiguration im Discord-Anhang:** Schlüssel mit `pass`, `pwd`, `pw`, `secret`, `token`, `key`, `auth`, `hash`, `rcon` oder `admin` im Namen werden geschwärzt. Ein Geheimnis unter anderem Namen, GUIDs und Spielernamen aus der Startliste gehen durch. Darum nur in einen privaten Kanal.
- **`/backup`:** nur für erlaubte Nutzer, mit Wartezeit und Obergrenze wie Start und Stopp. Wiederherstellen gibt es per Discord nicht.
- **Temperaturen** (`/api/system`): nur Sensorart, Chip- oder GPU-Name und Werte, keine Rechnernamen oder Pfade. `nvidia-smi` und unter Windows PowerShell (voller Pfad) laufen mit festen Argumenten, es gelangt nichts vom Nutzer hinein.

