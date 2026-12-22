# Discord-Benachrichtigungen

Das Panel kann kurze Meldungen in einen Discord-Kanal schicken: Server gestartet, gestoppt, abgestürzt (mit Neustartversuch), aufgegeben nach 3 Abstürzen, neue Spielversion verfügbar und Probleme mit dem playit-Agent. Meldungen, wenn ein Fahrer beitritt oder geht, gibt es nur für MX Bikes, nur dort kennt das Panel die Fahrerliste. Welche Meldungen kommen, stellst du unter Einstellungen → Benachrichtigungen ein. Standard sind Start, Stopp, Absturz und Aufgegeben.

Mit dem Discord-Bot gibt es zusätzlich einen Statuskanal und einen Ergebnis-Kanal für Backups und MX-Bikes-Sessions, siehe [discord-bot.md](discord-bot.md).

## Einrichten

In Discord: Servereinstellungen → Integrationen → Webhooks → Neuer Webhook, Kanal wählen, URL kopieren. Im Panel fügst du sie unter Einstellungen → Benachrichtigungen ein. Mit „Test senden“ prüfst du sie.

## Sicherheit

Wer die URL kennt, kann in den Kanal schreiben, gib sie nicht weiter. Das Panel zeigt sie nach dem Speichern nie wieder an, nur die letzten 4 Zeichen. Es akzeptiert nur Adressen von discord.com.

In den Meldungen stehen nie IP-Adressen, Passwörter, die Panel-Adresse, Zugangsdaten oder Dateipfade. Erwähnungen (`@everyone`, `@here`) sind ausgeschaltet. Ohne gespeicherten Webhook sendet das Panel nichts. Schlägt das Senden fehl, steht eine Zeile im Panel-Log, und Start und Stopp der Server bleiben davon unberührt.
