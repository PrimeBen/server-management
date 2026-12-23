# Server Management 2.6.2

Eine Prüfung des ganzen Codes: Fehler mit Datenverlust und Serverausfall behoben, dazu neue Karten im Beitritts-Kanal.

## Neu

- Discord-Bot: Die Nachricht im Beitritts-Kanal ist jetzt eine farbige Karte je Spiel. Adressen lassen sich mit einem Klick kopieren. Der Bot braucht dort zusätzlich das Recht „Links einbetten“.

## Behoben

- Panel: Ein zweiter Start oder `set-password` beendet keine laufenden Spielserver mehr. Passwörter mit Umlaut werden richtig gespeichert.
- MX Bikes: Nach dem Verschieben des Panel-Ordners löschte ein neuer Upload Mods, Einstellungen und Ergebnisse. Profile mit Umlaut fehlten im Backup.
- Minecraft: Ein Versionswechsel bei gestörtem Modrinth verlor Mods und schaltete abgeschaltete wieder ein. Ein Mod konnte eine Abhängigkeit für die falsche Version holen. Das Tages-Backup verhinderte den Autostart. Der Import konnte die falsche Welt nehmen oder halb fertig abbrechen.
- Assetto Corsa: Ein fremdes Paket konnte das Serverprogramm austauschen. Ein Zusatz-Layout ersetzte die ganze Strecke. Der Server konnte während eines Uploads starten.
- Backups: Das automatische Konfigurations-Backup lief öfter als einmal am Tag und verdrängte ältere. Der Zeitplan fiel in der Nacht der Zeitumstellung aus oder lief doppelt.
- Oberfläche: Beim Hochladen landeten Dateien nach einem Wechsel im falschen Spiel oder Ordner. Eine kurz getrennte Verbindung verwarf Eingaben. Doppeltipps luden doppelt hoch.
- playit.gg: Tunnel konnten doppelt entstehen oder gelöschte wiederkommen.
- Discord-Bot: `/minecraft restart` ließ den Server manchmal aus.
- Installation: Das Panel-Passwort landete im Systemprotokoll. Eine deutsche Firewall wurde nicht erkannt.
- Viele kleinere Fehler.

## Das verhält sich jetzt anders

- Pro Tag gibt es höchstens ein automatisches Konfigurations-Backup.
- Ein Strecken-ZIP ergänzt bei Assetto Corsa die vorhandene Strecke. Für eine saubere Neuinstallation löschst du sie vorher.
- Ein neuer Minecraft-Mod schaltet die Mods wieder ein, die er braucht. Ein Versionswechsel bricht ab, wenn Mojang nicht erreichbar ist.
- Darf das Panel seine Einstellungsdatei nicht lesen, startet es nicht mehr mit alten Werten. Dann im Panel-Ordner `sudo bash install.sh` ausführen.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus. Startet das Panel danach nicht, auf dem Server im Panel-Ordner `sudo bash install.sh` ausführen.

Wer den Beitritts-Kanal nutzt, erlaubt dem Bot dort „Links einbetten“.

## Hinweise

- Nicht auf einem echten Ubuntu-Server und nicht gegen echtes Discord geprüft, auch die Installationsskripte nicht.
- Offen: das Format für kostenlose playit-Tunnel, Umlaute in Mod-Dateinamen, und ein Mod-Update kann in seltenen Fällen einen anderen Mod derselben Seite löschen.
