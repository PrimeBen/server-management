# Server Management 2.4.2

Behebt die Verbindungsabbrüche bei Assetto Corsa hinter playit.gg.

## Behoben

- Assetto Corsa: Hinter playit.gg flogen alle Fahrer gleichzeitig raus („connection lost“). Der playit-Agent schließt TCP-Verbindungen, auf denen eine Minute lang nichts kommt, und beim Fahren nutzt Assetto fast nur UDP. Das Panel startet den Server hinter playit jetzt mit `EnableWeatherFx: false`. Dann sendet er jede Sekunde Daten, und die Verbindung bleibt offen.

## Hinweise

- Nach dem Update Assetto einmal stoppen und neu starten, sonst greift die Änderung nicht.
- Regen und weiche Wetterwechsel gibt es hinter playit damit nicht. Ohne playit kommt der alte Wert beim nächsten Start zurück.
- Auf einem echten Server hinter playit noch nicht geprüft.
- Wer länger als eine Minute lädt, kann beim Laden weiterhin rausfliegen.
