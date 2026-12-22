# Server Management 2.4.0

Korrekturen aus dem ersten Test auf einem echten Server.

## Neu

- MX Bikes: Einstellung „Ablauf“ unter „Server“ → „Rennen“ (nur freies Training oder Sessions). Mit freiem Training, der bisherigen Vorgabe, lässt sich keine Session starten.
- Discord-Bot: Statusmeldungen (gestartet, gestoppt, abgestürzt …) kommen als farbige Karte. Der Bot braucht dafür im Statuskanal „Links einbetten“.
- Panel: Die Spiele-Auswahl oben bleibt beim Scrollen sichtbar.

## Behoben

- Assetto Corsa: Es lassen sich nicht mehr Plätze speichern, als die Strecke Boxen hat. Wer keine Box hat, fällt durch die Map. Eine schon gespeicherte Aufstellung musst du einmal neu speichern. Content-Manager-Pakete werden nicht geprüft.
- Assetto Corsa: Eine Chatnachricht mit dem Text einer Rundenzeile zählt nicht mehr als Runde.
- `npm test` läuft jetzt auch mit Node 22.

## Offen

- Verbindungsabbrüche bei Assetto Corsa sind mit dieser Version nicht behoben.
