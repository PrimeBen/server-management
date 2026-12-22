# BeamMP-Server 3.9.3: Was bremst, was lässt sich einstellen?

Stand 22.12.2026. Nur aus Quellcode und Doku gelesen, **nichts auf einem echten Server gemessen**. „Schluss“ heißt: von mir gefolgert, steht so nicht in der Quelle. Versionen: Server v3.9.3, Client-Mod 4.23.2 (gleiche Takte im Entwicklungszweig), Launcher `92f41b6` (Mod-Download gleich wie in v2.8.1), playit-Agent `f72c1e7`, Linux 6.8.

## Kurzfassung

1. **Fahrverkehr wächst mit Spieler × Spieler × Autos.** 8 Spieler mit 1 Auto: etwa 5–10 Mbit/s Upload. 20 Spieler mit 2 Autos: bis etwa 130 Mbit/s. Haupthebel: `MaxCars` und `MaxPlayers`.
2. **Mod-Downloads laufen ungebremst über dieselbe Leitung.** Bei wenigen Spielern ist das eher das Problem als der Fahrverkehr (Schluss).
3. **Zwei harte Grenzen haben nichts mit Bandbreite zu tun:** höchstens 10 Verbindungen je Absender-IP, und Rauswurf, wenn *eine* Mod-Datei länger als 20 Minuten lädt.
4. BeamMP hat keine Einstellung für Senderate, Mod-Tempo oder Threads.

## Was bremst (nach Wirkung)

**1. Upload durch Fahrverkehr**
- Der Client schickt für jedes eigene Auto: Position alle 20 ms (höchstens 50/s, nie öfter als Bilder pro Sekunde), Eingaben bis 30/s, Elektrik bis 15/s, Antrieb bis 10/s, Bruchteile und Controller bis 15/s ([Takte](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/ge/extensions/MPUpdatesGE.lua#L15-L88)).
- Die Position geht **immer** raus, auch bei geparkten Autos ([positionVE](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/vehicle/extensions/BeamMP/positionVE.lua#L465-L505)). Eingaben ([Code](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/vehicle/extensions/BeamMP/MPInputsVE.lua)), Elektrik ([Code](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/vehicle/extensions/BeamMP/MPElectricsVE.lua)), Antrieb ([Code](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/vehicle/extensions/BeamMP/MPPowertrainVE.lua#L34-L52)) und Bruchteile ([Code](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/vehicle/extensions/BeamMP/nodesVE.lua#L209-L222)) nur bei Änderung. Komplette Knotendaten werden im Takt nicht gesendet.
- Position (`Z`) und Bruchteile/Controller (`X`) laufen über UDP, solange sie klein sind; Eingaben (`V`), Elektrik (`W`) und Antrieb (`Y`) über TCP ([Launcher](https://github.com/BeamMP/BeamMP-Launcher/blob/92f41b62029f74b110ccf3e089bc56a09d0a6f28/src/Network/GlobalHandler.cpp#L67-L99), [Server](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L1274-L1316)).
- Größe einer Position: etwa 300 Byte (eigene Nachbildung; das Testpaket im Server-Code hat rund 340, [Quelle](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TServer.cpp#L629-L630)). Komprimiert wird erst ab 400 Byte ([UDPSend](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L1318-L1339)), also hier meist gar nicht.
- Der Server schickt jedes Paket an alle anderen, ohne Entfernung oder Sichtweite zu prüfen ([SendToAll](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L1274-L1316)).

**2. Mod-Download beim Beitritt**
- Ein Spieler lädt eine Datei nach der anderen über seine normale TCP-Verbindung ([Launcher](https://github.com/BeamMP/BeamMP-Launcher/blob/92f41b62029f74b110ccf3e089bc56a09d0a6f28/src/Network/Resources.cpp#L437-L606)). Mehrere Spieler laden gleichzeitig, jeder in eigenem Thread ([Identify](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L284-L321)).
- Der Server schickt mit `sendfile`, so schnell die Leitung es hergibt. Es gibt **kein Tempolimit** ([SendFileToClient](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L1105-L1186)). Ein Download kann die Fahrer also ausbremsen (Schluss: gemeinsame Leitung, volle Warteschlange).
- Kein Fortsetzen innerhalb einer Datei: Sie liegt bis zum Ende im RAM des Spielers und wird erst dann gespeichert ([Launcher](https://github.com/BeamMP/BeamMP-Launcher/blob/92f41b62029f74b110ccf3e089bc56a09d0a6f28/src/Network/Resources.cpp#L556-L579)). Fertige Dateien bleiben im Cache, erkannt an Name + SHA-256 ([Cache](https://github.com/BeamMP/BeamMP-Launcher/blob/92f41b62029f74b110ccf3e089bc56a09d0a6f28/src/Network/Resources.cpp#L457-L525)). Gleicher Inhalt und Name = kein neuer Download. Neu gepackt oder umbenannt = alle laden neu.
- **20-Minuten-Falle:** Wer 20 Minuten kein Lebenszeichen hat, fliegt ([PPSMonitor](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TPPSMonitor.cpp#L67-L80)). Unter Linux wird dieser Zähler während `sendfile` nicht erneuert (nur in [TCPSend](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L565-L601) und im Nicht-Linux-Zweig). Schluss: 1 GB in einer Datei braucht mindestens 6,7 Mbit/s **je Spieler**.
- Wer lädt, belegt schon einen Platz ([InsertClient](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L536-L555)), bekommt aber noch keinen Fahrverkehr ([SendToAll](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L1274-L1316)).
- Erster Beitritt: Gesamtgröße zählt. Jeder weitere: Dateizahl zählt, denn pro Datei fallen Prüfsumme, 50 ms Pause, Kopie und Bestätigung durch das Spiel an ([Cache](https://github.com/BeamMP/BeamMP-Launcher/blob/92f41b62029f74b110ccf3e089bc56a09d0a6f28/src/Network/Resources.cpp#L457-L525)). Das belastet den Spieler, kaum den Server.

**3. Verbindungsgrenze je IP**
- Fest eingebaut: 10 gleichzeitige Verbindungen je IP, 128 insgesamt ([Konstanten](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L48-L50)). Die Sperre gilt für die ganze Spielzeit ([Identify](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L284-L321), [Authentication](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L551-L555)).
- Hinter playit.gg: Der Agent gibt jedem Spieler eine eigene Adresse 127.x.x.x, aber nur, wenn das Ziel `127.0.0.1` ist ([lan_address](https://github.com/playit-cloud/playit-agent/blob/f72c1e7ba8ea4134e1c3e18872d7ad7936be1a5f/packages/agent_core/src/network/lan_address.rs#L11-L56)). Bei einer LAN-IP oder `::1` kommen alle von einer Adresse, und Spieler 11 wird abgewiesen, egal was in `MaxPlayers` steht (Schluss).
- Ab **3.9.4** (am 22.12.2026 nur als Tag im Quellcode, noch kein fertiger Download) einstellbar: `BEAMMP_MAX_CONCURRENT_CONNECTIONS`, 1–128 ([Code](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.4/src/TNetwork.cpp#L49-L66)).

**4. CPU des Servers** (Last nicht gemessen)
- Zwei Threads je Spieler: Empfangen und Senden ([TCPClient](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L743-L792)). Der Sende-Thread wacht auch ohne Arbeit jede Millisekunde auf ([Looper](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L704-L741)).
- **Ein einziger** Thread nimmt alle UDP-Pakete an und verteilt sie ([UDPServerMain](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L119-L216)). 20 Spieler mit 1 Auto: bis 1.000 Pakete/s rein, 19.000/s raus. Hier zählt Tempo je Kern, nicht Kernzahl (Schluss).
- Große Pakete, etwa beim Spawnen, werden für **jeden** Empfänger neu komprimiert ([SendToAll](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TNetwork.cpp#L1274-L1316)). Viele Spawns auf einmal kosten also CPU.
- Die TCP-Warteschlange je Spieler hat keine Obergrenze ([EnqueuePacket](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/Client.cpp#L152-L155)). Ein sehr langsamer Spieler kostet RAM, bremst aber nicht direkt die anderen (Schluss).

**5. Lua-Plugins**
- Mit mindestens einem Plugin läuft die Ereignisschleife alle 10 ms, sonst alle 10 s. Timer sind so nur auf etwa 10 ms genau ([Schleife](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TLuaEngine.cpp#L105-L153)). Unter 25 ms warnt der Server ([Timer](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TLuaEngine.cpp#L982-L1002)). Ein kleiner Timer mit 1 s oder mehr ist billig (Schluss).
- **Teuer sind langsame Funktionen:** Solange ein überwachtes Ergebnis offen ist, dreht der Prüf-Thread ohne Pause ([ResultCheckThread](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TLuaEngine.cpp#L83-L104)). `MP.Sleep` oder langsame Dateizugriffe können so einen Kern auslasten (Schluss).
- Chat, Spawnen und Bearbeiten warten auf das Plugin, geprüft alle 10 ms ([WaitForAll](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TLuaEngine.cpp#L316-L337)).
- PluginMonitor prüft alle 3 s die Änderungszeit jeder Datei, die beim Start in `Resources/Server` lag. Geänderte `.lua` im Plugin-Ordner wird neu geladen, alles andere löst `onFileChanged` aus ([PluginMonitor](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TPluginMonitor.cpp#L24-L99)).

## Was der Betreiber einstellen kann

Das Panel übernimmt davon: 1 Auto als Standard, `Debug` aus, playit-Ziel `127.0.0.1`, BBR und Puffer (`install.sh`), Upload-Schätzung und Mod-Größen in der Oberfläche, Rang 6 als Schalter „Mod-Downloads bremsen“. Rang 5 (`tc`) richtet `sudo UPLOAD_MBIT=<Upload> bash install.sh` ein (Standard aus).

| Rang | Was | Empfehlung | Sicherheit |
|---|---|---|---|
| 1 | `MaxCars` | **1**; 2 nur bis etwa 8 Spieler. Doku: gilt je Spieler ([Doku](https://github.com/BeamMP/Docs/blob/d973b881682c08862e37c99726797d16c1002fa7/docs/en/server/server-maintenance.md?plain=1#L17-L35)) | hoch |
| 2 | `MaxPlayers` | Aus der Tabelle: höchstens 70 % des **gemessenen** Uploads. Bei 40 Mbit/s: 12 mit 1 Auto | hoch (Prinzip), mittel (Zahl) |
| 3 | Mods verkleinern oder anders verteilen | Unbenutzte Mods raus, je Datei unter etwa 500 MB, Dateien nicht ohne Grund neu packen | hoch |
| 4 | Verbindungsgrenze | playit-Ziel genau `127.0.0.1`; für mehr als 10 Spieler von einer IP Version 3.9.4 mit `BEAMMP_MAX_CONCURRENT_CONNECTIONS=32` | hoch |
| 5 | Upload formen (`tc`, einmal root) | Gesamt 90 % des echten Uploads, UDP zuerst, TCP nur mit dem Rest | mittel, ungetestet |
| 6 | Gleichzeitige Downloads begrenzen (Plugin) | höchstens 1–2; `onPlayerAuth` lehnt mit Text ab, gezählt von `onPlayerConnecting` bis `onPlayerJoining`/`onPlayerDisconnect` ([Ereignisse](https://github.com/BeamMP/Docs/blob/d973b881682c08862e37c99726797d16c1002fa7/docs/en/scripting/server/latest-server-reference.md?plain=1#L1095-L1160)) | mittel, ungetestet |
| 7 | `Debug` | `false`. Sonst eine Logzeile je Kompression und Ereignis, jeweils sofort auf Platte ([Comp](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/Common.cpp#L442-L458), [Log](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TConsole.cpp#L116-L123)) | hoch |
| 8 | Plugins | Timer ab 1000 ms, kein `MP.Sleep`, Daten nicht in `Resources/Server` ablegen | hoch (Code), Wirkung mittel |
| 9 | BBR + `fq` | an lassen, wirkt auf Downloads, nicht auf UDP-Positionen | mittel |
| 10 | `net.core.rmem_default`, `wmem_default` | 1048576, vor dem Serverstart; nur wenn `UdpRcvbufErrors` in `nstat -az` steigt | niedrig |

- **Mods von woanders:** Eine Download-Adresse gibt es nicht. Der Launcher nimmt aber eine Datei, die der Spieler vorher selbst in seinen Cache-Ordner gelegt hat, wenn Name und Prüfsumme passen ([Cache](https://github.com/BeamMP/BeamMP-Launcher/blob/92f41b62029f74b110ccf3e089bc56a09d0a6f28/src/Network/Resources.cpp#L457-L525)). Das entlastet die Leitung am stärksten. Mit `protectmod <datei.zip> true` gibt der Server die Datei gar nicht mehr heraus ([Doku](https://github.com/BeamMP/Docs/blob/d973b881682c08862e37c99726797d16c1002fa7/docs/en/server/create-a-server.md?plain=1#L250-L257)). Nach einer Änderung der Datei steht der Schutz wieder auf „aus“ ([RefreshFiles](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TResourceManager.cpp#L93-L180)).
- **Ohne Neustart:** `MaxPlayers`, `MaxCars`, `Debug` und `InformationPacket` sind im Betrieb änderbar ([Settings](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/Settings.cpp#L43-L60)), über den Konsolenbefehl `settings`.
- **Umgebungsvariablen:** `BEAMMP_` + `DEBUG`, `PRIVATE`, `IP`, `PORT`, `MAX_CARS`, `MAX_PLAYERS`, `MAP`, `NAME`, `DESCRIPTION`, `TAGS`, `RESOURCE_FOLDER`, `AUTH_KEY`, `LOG_CHAT`, `ALLOW_GUESTS`, `INFORMATION_PACKET`, `IM_SCARED_OF_UPDATES`, `UPDATE_REMINDER_TIME` ([TConfig](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/TConfig.cpp#L32-L69)); dazu `BEAMMP_PROVIDER_` + `UPDATE_MESSAGE`, `DISABLE_CONFIG`, `DISABLE_MP_SET`, `PORT_ENV`, `IP_ENV` ([Env](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/Env.cpp#L31-L50)). Für die Leistung zählen nur `MAX_CARS`, `MAX_PLAYERS`, `DEBUG`.
- **Startoptionen:** `--help`, `--version`, `--config`, `--port`, `--working-directory` ([main](https://github.com/BeamMP/BeamMP-Server/blob/v3.9.3/src/main.cpp#L39-L101)). Keine betrifft die Leistung.
- **Praktisch ohne Wirkung** (Schluss): `LogChat` (eine Zeile je Nachricht), `InformationPacket` (nur Anfragen Fremder), `Tags`, `UpdateReminderTime` (nur Update-Hinweis).

### Netz: direkt oder hinter playit?
- **Direkt:** Kernel-Einstellungen wirken auf BeamMPs eigene Sockets. **Hinter playit** spricht BeamMP nur lokal mit dem Agenten; ins Internet sendet der Agent.
- playit schickt den UDP-Verkehr **aller** Spieler über einen gemeinsamen Socket ([udp_channel](https://github.com/playit-cloud/playit-agent/blob/f72c1e7ba8ea4134e1c3e18872d7ad7936be1a5f/packages/agent_core/src/network/udp/udp_channel.rs#L57-L92)). `fq maxrate` begrenzt auch UDP je Datenstrom ([sch_fq](https://github.com/torvalds/linux/blob/v6.8/net/sched/sch_fq.c#L714-L755)) und würde dort alle Fahrer zusammen drosseln: **nicht benutzen**. Auch CAKE gibt diesem einen Strom nur einen Anteil neben jedem Download (Schluss). Deshalb UDP ausdrücklich bevorzugen, etwa mit HTB-Klassen ([tc-htb](https://man7.org/linux/man-pages/man8/tc-htb.8.html)).
- `tcp_slow_start_after_idle=0`: hilft höchstens zwischen zwei Mod-Dateien, mit BBR ohne Wirkung ([tcp.h](https://github.com/torvalds/linux/blob/v6.8/include/net/tcp.h#L1451-L1463)).
- `tcp_notsent_lowat`: begrenzt Ungesendetes je TCP-Socket ([Kernel-Doku](https://github.com/torvalds/linux/blob/v6.8/Documentation/networking/ip-sysctl.rst)). Fahrer nutzen andere Sockets als Downloads, also kein erkennbarer Nutzen (Schluss).
- `rmem_default`/`wmem_default`: BeamMP setzt keine Puffergrößen, deshalb gelten sie für UDP. Für TCP zählen `tcp_rmem`/`tcp_wmem` ([Kernel-Doku](https://github.com/torvalds/linux/blob/v6.8/Documentation/networking/ip-sysctl.rst)).

## Was nicht geht
- **Senderate senken:** Die Takte stehen fest im Client ([Takte](https://github.com/BeamMP/BeamMP/blob/33402737a9966e6563515d7c0ea65a5ce2736798/lua/ge/extensions/MPUpdatesGE.lua#L15-L88)), der Server hat keine Einstellung dafür.
- **TCP_NODELAY einschalten:** Der Server setzt es nicht (Suche im ganzen Quellcode, kein Treffer), und eine sysctl dafür fehlt. Eingaben und Elektrik können sich dadurch um bis zu eine Ping-Zeit verspäten (Schluss aus der [Kernel-Regel](https://github.com/torvalds/linux/blob/v6.8/net/ipv4/tcp_output.c#L1976-L1989)). Positionen sind UDP und nicht betroffen.
- **Drosseln ohne root im Betrieb:** `tc` braucht `CAP_NET_ADMIN` ([man](https://man7.org/linux/man-pages/man7/capabilities.7.html)). `SO_MAX_PACING_RATE` braucht kein root, muss aber am Socket selbst gesetzt werden, und BeamMP tut das nicht. Theoretisch könnte der Elternprozess den Socket mit `pidfd_getfd` holen ([man](https://man7.org/linux/man-pages/man2/pidfd_getfd.2.html)); ungetestet, keine Empfehlung. Praktisch: `tc` einmal bei der Installation als root einrichten.
- **Mehr UDP-Threads oder andere Kompression:** nicht vorgesehen.

## Rechentabelle Upload
Formel: **Mbit/s ≈ N × (N − 1) × C × 0,09 bis 0,17** (N = fertig geladene Spieler, C = Autos je Spieler).

| Spieler | 1 Auto | 2 Autos | Positionspakete/s raus (1 / 2 Autos, 50/s) |
|---|---|---|---|
| 4 | 1–2 | 2–4 | 600 / 1.200 |
| 8 | 5–10 | 10–19 | 2.800 / 5.600 |
| 12 | 12–22 | 23–45 | 6.600 / 13.200 |
| 16 | 21–41 | 42–81 | 12.000 / 24.000 |
| 20 | 34–64 | 67–129 | 19.000 / 38.000 |

Annahmen: niedrig = 30 Bilder/s und wenig Lenken; hoch = 50 Positionen/s, dauernd Eingaben (30/s) und Elektrik (15/s). Position 290–310 Byte + 28 Byte IP/UDP; Eingaben 45 und Elektrik 60 Byte (geschätzt) + 4 Byte Kopf + 52 Byte TCP/IP. Nicht enthalten: Downloads, Spawns, Chat, Ethernet/PPPoE. Ein geparktes Zweitauto spart nur den TCP-Teil. playit hängt je UDP-Paket 20–48 Byte an ([udp_proto](https://github.com/playit-cloud/playit-agent/blob/f72c1e7ba8ea4134e1c3e18872d7ad7936be1a5f/packages/agent_proto/src/udp_proto.rs#L17-L24)), also etwa 6–14 % mehr.

**Was BeamMP selbst sagt:** mindestens 50 MiB RAM, über 1 GHz, „preferably multicore“, **5–10 Mb/s Upload** ([FAQ](https://github.com/BeamMP/Docs/blob/d973b881682c08862e37c99726797d16c1002fa7/docs/en/FAQ/server-faq.md?plain=1#L19-L26)), ohne Spielerzahl. Das passt zu etwa 8 Spielern mit 1 Auto. `MaxPlayers`: „Any Number ≥ 1“ ([Doku](https://github.com/BeamMP/Docs/blob/d973b881682c08862e37c99726797d16c1002fa7/docs/en/server/server-maintenance.md?plain=1#L17-L35)). Schlüssel begrenzen die Zahl der **Server**, nicht der Spieler ([Doku](https://github.com/BeamMP/Docs/blob/d973b881682c08862e37c99726797d16c1002fa7/docs/en/server/create-a-server.md?plain=1#L75-L77)). Eine Empfehlung für höchstens so viele Spieler oder Autos habe ich in der englischen Doku nicht gefunden.

## Quellen
Jede Aussage oben verlinkt auf Datei und Zeile. Gelesene Stände:
- Server: [v3.9.3](https://github.com/BeamMP/BeamMP-Server/tree/v3.9.3), Vergleich mit [v3.9.4](https://github.com/BeamMP/BeamMP-Server/tree/v3.9.4)
- [Client-Mod](https://github.com/BeamMP/BeamMP), [Launcher](https://github.com/BeamMP/BeamMP-Launcher), [Doku](https://github.com/BeamMP/Docs), [playit-Agent](https://github.com/playit-cloud/playit-agent)
- [Linux 6.8](https://github.com/torvalds/linux/tree/v6.8) und die [Linux-Handbuchseiten](https://man7.org/linux/man-pages/)
