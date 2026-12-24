# Server Management 2.9.0

Neuer Weg „Über ZeroTier“ bei MX Bikes (mit echtem ZeroTier noch nicht getestet), dazu kleine Verbesserungen und behobene Fehler.

## Neu

- MX Bikes: Unter „Erreichbarkeit“ gibt es „Über ZeroTier“, ein virtuelles LAN ohne Portfreigabe. Das Panel zeigt den Befehl für den Server-Rechner, erkennt die Adresse und zeigt sie auch im Discord-Bot, in „Beitreten.bat“ und im Beitritts-Link. playit.gg ist dann für MX Bikes aus.
- MX Bikes: Die „Löschen“-Knöpfe unter „Auf dem Server“ sind rot ausgefüllt.

## Behoben

- Minecraft: Der Whitelist-Schalter verwarf bei laufendem Server Einstellungen, die seit dem Start geändert waren.
- Minecraft: Gleichzeitige Abfragen der Spielerliste schrieben manchmal die Antwort auf `list` in die Konsole.
- Panel: Lag `index.html` mit Windows-Zeilenenden auf der Platte, blockierte der Browser das Skript für das Design.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus.

## Hinweise

- ZeroTier wurde nur mit einer Attrappe geprüft. Ob MX Bikes den Server unter „Race“ → „Local“ zeigt, ob man dort das Bike wechseln kann und wie hoch der Ping ist, ist offen.
- Den ZeroTier-Befehl muss jemand mit sudo einmal am Server-Rechner ausführen.
- Jeder Mitfahrer braucht ZeroTier und deine Freischaltung. Wer freigeschaltet ist, erreicht den ganzen Server-Rechner.
- Nicht auf einem echten Linux-Spielserver geprüft.
