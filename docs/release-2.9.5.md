# Server Management 2.9.5

Fehler behoben, vor allem beim Installieren von Mods und beim Wiederherstellen. Bitte bald aktualisieren: die Fehler mit „Bonus“-Ordnern und der Minecraft-Welt kamen mit 2.9.2 und 2.9.3 hinein.

## Behoben

- Mods: Beim Installieren wurden Ordner mit Namen wie „Bonus“, „Optional“, „Extra“ oder „Backup“ weggelassen und mit dem Archiv gelöscht.
- Mods: Ein Vorschaubild in einem Kategorie-Ordner machte aus mehreren Strecken eine unbrauchbare.
- Mods: „Paket löschen“ entfernte auch eine eigene Strecke mit demselben Dateinamen in einer anderen Kategorie.
- Minecraft: Eine Welt ohne `level.dat` kam beim Wiederherstellen durcheinander zurück. Liegt die Welt auf einer anderen Platte, klappt das Wiederherstellen jetzt auch.
- Scheiterte der Neustart nach einem Absturz, wurde er nicht wiederholt.
- BeamMP: Die ausgewählte Karte bleibt, solange eine andere Mod sie mitbringt. Eine verlassene Suche zeigt nicht mehr „Suche läuft“. Lange beamng.com-Links werden angenommen.
- Oberfläche: Die halb getippte ZeroTier-ID bleibt, „Wird geladen“ hängt nach einem Fehler nicht mehr, das Zahnrad verdeckt keine Felder.

## Update

Im Panel auf das Zahnrad und dort aktualisieren. Laufende Spielserver gehen dabei aus.

## Hinweise

- Nur unter Windows und mit Attrappen geprüft. Ubuntu, Wine, ein echter Router, Discord und ZeroTier sind nicht getestet.
- Wer eine Strecke aus einem Archiv mit „Bonus“-Ordner vermisst, installiert sie noch einmal.
