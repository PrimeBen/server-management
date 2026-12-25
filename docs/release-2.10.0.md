# Server Management 2.10.0

Neue MX-Bikes-Einstellungen und eine stabilere Verbindung.

## Neu

- MX Bikes: Auf der Seite „Server“ gibt es den Haken „Overjump Crash“ (ab MX Bikes Beta 21e).
- MX Bikes: Unter „Mehr Einstellungen“ kommen Spurrillen (Stärke, zurücksetzen), Wind (Richtung, Stärke), Streckenoberfläche behalten und echtes Wetter dazu.
- playit.gg: Geht der Agent aus oder startet er nicht (z. B. kein Internet nach einem Neustart), versucht es das Panel weiter: dreimal schnell, dann alle 5 Minuten. Bisher gab es irgendwann auf.
- playit.gg: Alle 10 Minuten prüft das Panel die Tunnel. Ein fehlender oder abgeschalteter Tunnel und ein neuer Port werden gemeldet, ein neuer Adressname wird übernommen.
- ZeroTier (MX Bikes): Verliert der Server die ZeroTier-Adresse, meldet das Panel es.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus.

## Hinweise

- Der Ping wird dadurch nicht besser, Ausfälle werden nur schneller behoben und gemeldet.
- Die Discord-Meldungen dazu kommen nur, wenn die playit-Meldungen eingeschaltet sind.
- Geprüft nur unter Windows mit Nachbauten. Ubuntu, echtes playit, ZeroTier und ein echter Spielserver sind nicht getestet. Dass Overjump Crash in den Abschnitt `[hardcore]` gehört, ist aus dem Spielprogramm abgeleitet, nicht offiziell dokumentiert.
