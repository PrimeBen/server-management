# Laufzeit: laufende Spielserver schneller machen

Nichts davon ist auf einem echten Linux-Server gemessen (Entwicklung auf Windows, Tests mit Fake-Prozessen). Jede Maßnahme steht in einem benannten Block und lässt sich abschalten.

| Maßnahme | Wo | Abschalten | Begründung / Unsicherheit |
|---|---|---|---|
| Panel-Hintergrundarbeit unter `ionice -c3` + `nice -n 10` (Entpacken, Installieren, Minecraft-Backup/Wiederherstellen) | `resources.lowPriority`, genutzt von `files.js`, `minecraft.js` | Helfer aus den Aufrufen nehmen | Ohne die Tools unverändert. `ionice -c3` (Idle) kann ein Backup bei dauernd ausgelasteter Platte lange bremsen; Ziel ist genau das. |
| Minecraft: Aikar-G1-Flags, `-Xms`=`-Xmx` bei gesetztem RAM-Limit, `AlwaysPreTouch` nur wenn Heap ≤ 50 % freier RAM, `-Xmx` ≤ RAM − 1 GB | `JVM_TUNING`, `jvmArgs()` in `minecraft.js` | `JVM_TUNING = false` | Flags mit Java 21 geprüft (JVM startet), für 17 und 25 nach Kenntnis vorhanden, nicht getestet. G1 bleibt: generatives ZGC ist ohne Messung kein klarer Gewinn bei kleinen Servern. |
| MX Bikes: `WINEESYNC=1`, `WINEFSYNC=1` | `WINE_TUNING` in `mxbikes.js` | `{}` setzen, oder Variable in der Panel-Umgebung vorgeben (gewinnt) | Wirkt nur mit passendem Kernel/Wine, sonst ignoriert. Xvfb bleibt unverändert: `xvfb-run` nutzt schon 640x480x8. |
| AssettoServer: `DOTNET_gcServer=0`, `DOTNET_gcConcurrent=0`, `DOTNET_TieredPGO=0` | `DOTNET_TUNING` in `assetto.js` | `{}` setzen | Schwächste Begründung (weniger Threads und Instrumentierung auf wenigen Kernen), ungemessen. |
| BeamMP: ein Auto pro Spieler als Standard, Upload-Schätzung, auf Wunsch nur ein Mod-Download gleichzeitig | `beammp.js` | „Mod-Downloads bremsen“ in den Einstellungen (Standard aus) | BeamMP hat keine Einstellung für Senderate oder Download-Tempo. Herleitung in [beammp-leistung.md](beammp-leistung.md), nicht auf einem echten Server gemessen. |
| Optional: Upload aufteilen (HTB, UDP zuerst, 90 % des gemessenen Uploads, Heimnetz ausgenommen) | `scripts/upload-shaper.sh`, Dienst `mxb-upload-shaper` | Standard aus; `UPLOAD_MBIT=0` beim Installieren | Ein Mod-Download soll die Fahrer nicht ausbremsen. Bei einem Fehler entfernt sich die Regel selbst. Nur mit Attrappen getestet. Prüfen: `tc -s class show dev <Netzwerkkarte>`, Klasse 1:10 ist der Spielverkehr. |
| systemd: `LimitNOFILE=65536` | `install.sh` | Zeile entfernen | Viele Sockets; Wine-esync braucht ein hohes Limit. `NoNewPrivileges`/`ProtectSystem` unverändert. `Nice=` nur mit `GAME_PRIORITY=1` (nächste Zeile). |
| Optional: höhere CPU-Priorität für Panel und Spielserver (`Nice=-5`) | `install.sh`, Zeile `NICE_LINE` | `sudo bash install.sh` ohne die Variable | Standard aus, weniger Ping unter Last. Kinder erben den Wert. Nicht auf einem echten Linux-Rechner getestet. |
| Temperaturen im Auslastungskasten | `server/sensors.js`, `/api/system` | – | Höchstens alle 5 s, ohne eigenen Timer, nur bei offenem Panel; der letzte Wert kommt sofort, das Auslesen läuft dahinter. Linux: sysfs/hwmon und `nvidia-smi`. Windows: `nvidia-smi` und per PowerShell LibreHardwareMonitor (Timeout 6 s, ohne das Programm 5 Minuten Pause). |
| sysctl: UDP/TCP-Puffer, Backlog, `tcp_slow_start_after_idle=0`, `tcp_fastopen=3`, BBR nur wenn der Kernel es kann | `/etc/sysctl.d/99-server-management.conf` | `TUNE_NETWORK=0` beim Installieren; Rückgängig: Datei löschen, Rechner neu starten | Übliche, konservative Werte. Gewinn für Spieler-Ping nicht gemessen. |
| Anzeige „Server: x % CPU, y GB RAM“ | `procstat.js`, `/api/system` (`games`) | – | Summe der Prozessgruppe aus `/proc`, CPU in % der ganzen Maschine (wie die CPU-Zeile), nur bei laufendem Spiel und nur wenn das Panel offen ist (nutzt die vorhandene 10-s-Abfrage). Windows: keine Anzeige. |

Panel-Audit: Timer sind sparsam (SSE-Ping 25 s, Verlauf 1 min, Live-Timing 2 s, Sitzungen 60 s, Minecraft 10 min), Konsolen-Log ist auf 1000 Zeilen begrenzt. Nichts geändert.

## Auf dem echten Server prüfen
- Vorher/Nachher: `top -H` (CPU der Threads), `iostat -x 2` während eines Backups (Spiel darf nicht ruckeln), `ss -u -a` / `ss -tin`, Ping im Spiel.
- `ps -o pid,ni,cls,args -C bsdtar,tar` während Entpacken/Backup: Nice 10 und `ionice -p <pid>` zeigt „idle“.
- `systemctl show mxb-panel -p Nice` und `ps -o pid,ni,args -C node,java,wine64` (mit `GAME_PRIORITY=1`).
- `sysctl net.ipv4.tcp_congestion_control net.core.rmem_max`, `systemctl show mxb-panel -p LimitNOFILE`.
- Minecraft: `ps aux | grep java` zeigt die Flags; Start in der Konsole beobachten (JVM-Fehler bei unbekannter Option würde dort stehen). GC-Pausen mit `-Xlog:gc` vergleichen.
- Wine: `cat /proc/<wine-pid>/environ | tr '\0' '\n' | grep WINE`; `WINEFSYNC` ohne Unterstützung darf keine Fehlermeldung erzeugen.
