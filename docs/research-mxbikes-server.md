# Recherche: MX Bikes Dedicated Server (Stand 23.12.2026)

Zitate kamen über ein Werkzeug, das Seiten zusammenfasst; Wortlaut vor Weiterverwendung an der Quelle prüfen.
Kürzel: [DS] https://forum.mx-bikes.com/index.php?topic=197.0 (PiBoSo) · [News] https://www.mx-bikes.com/?page=news

## 1. category und allowed_bikes ([event])
- `category`: mehrere mit `/`, z. B. `MX1/MX2`; leer = offen. [DS]
- `allowed_bikes`: "list of ID of allowed bikes", mit `/` getrennt, z. B. `350xf/450xf`. [DS]
- Bike-ID = Name des Bike-Ordners: https://forum.mx-bikes.com/index.php?topic=3914.0 . Die `ID` oben in der `.cfg` soll dem Ordnernamen entsprechen: https://docs.piboso.com/wiki/index.php/Bike_Creation_Guide
- Dass der `.pkz`-Dateiname zählt: keine Quelle.
- Kombinieren: ja, beta15 "limit a server to specific bikes, in addition to categories". [News] Ob beides gleichzeitig gelten muss (UND/ODER): keine Quelle.

## 2. Beitritt mit falschem Bike
- Keine Primärquelle, was der Fahrer dann sieht, weder über die Serverliste noch mit `-directconnect`.
- Nur Indizien: beta17 "fix: wrong missing category shown when trying to connect" [News]. Ein Nutzer meldet "Wrong Category" und Fragezeichen in der Bike-Auswahl vor dem Beitritt (unbeantwortet): https://steamcommunity.com/app/655500/discussions/0/3111393214043971051/
- `-directconnect IP:Port`: https://forum.mx-bikes.com/index.php?topic=1638.0 . Passwort dabei nicht möglich (Forennutzer teeds 2023, nicht PiBoSo), ebenda.

## 3. Strecke/Kategorie im laufenden Betrieb
- Kein dokumentierter Befehl zum Wechseln von Strecke oder Kategorie.
- Servereingabe: `!restart`, `!admin`, `!whitelist update`, `!blacklist update`. [DS]
- Remote-Admin (UDP) schickt Text/Befehle: https://forum.mx-bikes.com/index.php?topic=3891.0 , Beispielcode http://www.kartracing-pro.com/downloads/remoteadmin.c
- Admins können im Spiel eine Session anspringen oder neu starten (Event Info), `!eject`, `!black`: https://docs.piboso.com/wiki/index.php/Online_Racing
- Offener Hinweis: beta18b "tracks categories in the admin page" [News]; was diese Seite kann: keine Quelle.

## 4. Streckenrotation
- Bis 10 Plätze (`[event] track`, `[events] track2..track10`); "move to the next at each restart", danach von vorn. [DS]
- `restart_delay`: "server restart time in seconds", Standard 300, 0 = kein Neustart. [DS]
- `tracks_shuffle`: 0 aus, 1 beim Start, 2 auch am Listenende. [DS]
- Ob nach Beenden und Neustart des **Programms** bei Platz 1 begonnen wird: nicht dokumentiert.

## 5. Admin werden
- `!admin <Name oder #Startnummer>` in der Servereingabe. [DS]
- `admin_password` steht in `[connection]`, ohne Erklärung. [DS] Laut Forennutzern beim Beitritt als Passwort eingeben: https://forum.mx-bikes.com/index.php?topic=197.15
