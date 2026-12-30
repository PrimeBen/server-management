# Server Management 3.3.0

MX Bikes: Strecke in Discord wechseln, Overjump Crash lässt sich ausschalten, bessere ZeroTier-Datei.

## Neu

- Discord-Bot: `/mxbikes strecke` zeigt die Strecken des Spiels und die installierten. Auswählen, Enter. Läuft der Server, startet er dabei neu, und wer gerade fährt, fliegt raus. Wechseln dürfen nur die Leute, die auch Server starten und stoppen dürfen.
- „ZeroTier-Vorrang.bat“ (Version 2): Sie wartet ohne Zeitlimit auf MX Bikes und stellt den Vorrang erst zurück, wenn das Spiel 15 Sekunden zu ist. Sie zeigt Fehler an, warnt vor einem anderen VPN mit Vorrang und startet auch aus Ordnern mit „&“ im Namen.
- Das Panel weist darauf hin, dass MX Bikes beim Öffnen des Admin-Fensters im Spiel abstürzen kann, und zeigt, wie es ohne geht.

## Behoben

- „Overjump Crash“ ließ sich nicht ausschalten, wenn es noch nie gespeichert war. Es gibt jetzt „Standard“, „An“ und „Aus“.
- ZeroTier: Ist der Server in zwei Netzen, nimmt das Panel die Adresse aus dem eingetragenen Netz.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus. Danach den MX-Server starten: Dann verschickt der Bot die neue ZeroTier-Datei. Wer die alte hat, soll sie löschen. Beim Start der neuen steht oben „Version 2“.

Für Overjump Crash: „Server“ → „Regeln“ → „Aus“, speichern, Server neu starten.

## Hinweise

- Der Absturz beim Admin-Fenster im Spiel ist nicht behoben, die Ursache ist nicht bekannt.
- Nicht geprüft: die Auswahlliste gegen echtes Discord, Overjump Crash im Spiel und ein ganzer Durchlauf der ZeroTier-Datei mit Admin-Rechten und Spiel.
- Das schwarze Fenster der ZeroTier-Datei nicht mit dem X schließen, sonst bleibt der Vorrang an.
