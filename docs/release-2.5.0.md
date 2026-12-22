# Server Management 2.5.0

BeamMP (BeamNG.drive) ist dabei, und bei jedem Spiel wählst du jetzt selbst zwischen playit.gg und Router.

## Neu

- BeamMP: installieren, starten, Einstellungen, Mods und Karten als ZIP (auch mehrere auf einmal), Spielerliste mit Kicken, Hinweis auf neue Versionen, Backups der Einstellungen und Discord-Befehle (`/beammp`). Den Tunnel bei playit.gg legt das Panel selbst an.
- Auswahl „Über playit.gg“ oder „Über den Router“ bei jedem Spiel. Das Panel merkt sich die Wahl, auch „Alles einrichten“ hält sich daran. Ohne Wahl bleibt es wie bisher.
- BeamMP flüssiger: geschätzter Upload neben „Max. Spieler“, Größe jeder Mod und auf Wunsch „Mod-Downloads bremsen, solange jemand fährt“.
- `sudo UPLOAD_MBIT=<gemessener Upload> bash install.sh` lässt Spielverkehr vor Downloads raus. Standard ist aus, `UPLOAD_MBIT=0` schaltet es wieder ab.

## Behoben

- Schnelles Umschalten zwischen playit.gg und Router konnte den Port im Router geschlossen lassen.
- Beim Umstellen auf den Router meldete das Panel „freigegeben“, auch wenn der Anschluss keine eigene IPv4-Adresse hat.

## BeamMP einrichten

1. Auf keymaster.beammp.com mit Discord anmelden und einen kostenlosen Key anlegen.
2. Im Panel unter BeamMP → „Einstellungen“ den AuthKey eintragen und speichern.
3. Unter „Übersicht“ auf „Alles einrichten und starten“ klicken.

## Hinweise

- BeamMP braucht bei playit.gg Premium (TCP). Über den Router geht es ohne.
- Ist auf dem Server die Firewall `ufw` an und BeamMP läuft über den Router: einmal `sudo bash install.sh` ausführen, das öffnet Port 30814.
- Noch nicht gegen einen echten BeamMP-Server, ein echtes playit-Konto oder einen echten Router geprüft. Wer hinter playit.gg länger als 60 Sekunden an einer Karte lädt, kann getrennt werden.
