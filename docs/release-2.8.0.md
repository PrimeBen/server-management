# Server Management 2.8.0

Die Seite „Auf dem Server“ bei MX Bikes ist neu, dazu viele behobene Fehler.

## Neu

- MX Bikes: Die Klasse wählst du in einem Auswahlfeld, mit den Namen aus dem Spiel.
- MX Bikes: Die Strecken haben eine Suche, die Rotation steht oben. Alles speichert von selbst.
- Einzelne Bikes lassen sich nicht mehr freigeben, nur ganze Klassen. Eine alte Einstellung bleibt, bis du eine Klasse wählst.

## Behoben

- MX Bikes: Unter Linux konnte ein Neustart zu schnell kommen, auch über Discord. Gelöschte OEM-Bikes tauchten wieder auf; ihr Lackierungs-Ordner wird jetzt mitgelöscht, auch mit eigenen Lackierungen. „Jetzt fahren“ verliert keine Auswahl mehr.
- Minecraft: „Stopp“ während eines Backups wurde ignoriert. Eine neue Mod konnte eine benötigte Mod zurücksetzen. Beim Welt-Import von Paper gingen Nether und End verloren. Ein Mod-Upload überschrieb eine benutzte Datei. Abgebrochene Backups blieben liegen.
- Zeitplan: Ein Start kurz nach einem Stopp fiel aus.
- Einrichtung: Getippter Servername und Passwort wurden manchmal überschrieben.
- Kleinigkeiten bei Uploads, Anmelde-Haken, Verlauf, Router-Adresse und `set-password`.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus.

## Hinweise

- Eine neue Klasse gilt erst nach einem Neustart des Servers.
- „Wrong category“ beim Beitreten ist damit nicht sicher behoben.
- Nicht auf einem echten Linux-Spielserver geprüft.
