# Recherche: Fragen zur Prüfung (Stand 24.12.2026)

Quellen teils über ein Werkzeug, das Seiten zusammenfasst; die UPnP-PDFs wurden als Volltext gelesen. Nichts davon wurde auf einem Ubuntu-Rechner oder Router ausprobiert.
Kürzel: [tar] https://raw.githubusercontent.com/libarchive/libarchive/master/tar/bsdtar.1 · [v1] https://upnp.org/specs/gw/UPnP-gw-WANIPConnection-v1-Service.pdf · [v2] https://upnp.org/specs/gw/UPnP-gw-WANIPConnection-v2-Service.pdf

## 1. `bsdtar -czf` und ein verlinktes `./world`
- Ja, ohne Option wird nur die Verknüpfung gespeichert: "Normally, symbolic links are archived as such." [tar, bei `-L`]
- `-H`: "Symbolic links named on the command line will be followed". `-L` (gleich `-h`) folgt allen Verknüpfungen. [tar]
- Folgerung für `server/games/minecraft.js` (`-C serverDir ./world`): `./world` steht auf der Befehlszeile, `-H` sollte also reichen. Verknüpfungen weiter innen bleiben dann Verknüpfungen.

## 2. UPnP: `NewLeaseDuration=0`
- v1: "A value of 0 means the port mapping is static." Der Wertebereich ist `ui4`, "0 to maximum value of ui4" Sekunden, also keine kleinere Höchstdauer. [v1, Tabelle der Zustandsvariablen] Dauerhaft über Router-Neustarts ist auch das nicht zugesichert. [v1, 2.2.14]
- v2: erlaubt 0 bis 604800 Sekunden (eine Woche), empfohlen 3600. [v2, 2.3.16]
- v2: 0 von alten Programmen "MUST be interpreted as the maximum value (e.g. 604800 seconds, which corresponds to one week)". Unbegrenzte Freigaben gehen nur noch über die Router-Oberfläche u. Ä. [v2, 2.3.16]
- v2: Freigaben müssen einen Neustart des Routers nicht überstehen. [v2, 2.3.16]
- Folgerung für `server/upnp.js`: Die „dauerhafte“ Freigabe (`args(0)`) kann auf einem v2-Router nach höchstens einer Woche ablaufen. Sie muss dann erneuert werden.

## 3. Ubuntu: `nice -n 10 bsdtar`, bsdtar fehlt
- Exit-Status **127** ("if COMMAND cannot be found"). https://manpages.ubuntu.com/manpages/noble/en/man1/nice.1.html
- stderr (GNU): `nice: ` + Name in Anführungszeichen + `: ` + Fehlertext von ENOENT, also sinngemäß `nice: 'bsdtar': No such file or directory`. Zeichen und Sprache hängen vermutlich von der Locale ab (nicht geprüft). https://raw.githubusercontent.com/coreutils/coreutils/master/src/nice.c
- Ab Ubuntu 25.10 kommen die Kernwerkzeuge aus `rust-coreutils` (https://documentation.ubuntu.com/release-notes/25.10/). Dessen `nice` liefert ebenfalls 127 und `nice: <Name>: <Fehler>`. https://raw.githubusercontent.com/uutils/coreutils/main/src/uu/nice/src/nice.rs
- Node `execFile`: **kein ENOENT**. `nice` selbst startet ja; `err.code` ist die Zahl 127, die Meldung ist `Command failed: <Befehl>` plus stderr. https://raw.githubusercontent.com/nodejs/node/main/lib/child_process.js `ENOENT` "is also emitted when the command does not exist" (https://nodejs.org/api/child_process.html, bei `spawn`), das betrifft nur das zuerst gestartete Programm. Im Panel ist das `ionice`, wenn vorhanden (`server/resources.js`); die 127 kommt dann von `nice` durch die Kette.
- Folgerung für `server/files.js` (`extractError`): Der Hinweis „bsdtar fehlt“ prüft auf `ENOENT` und greift hinter `ionice`/`nice` nicht. Es erscheint „Die Datei ist vermutlich beschädigt“.
