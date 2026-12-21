# App aufs Handy (vorbereitet)

Das Panel lässt sich als App auf den Startbildschirm legen. Das ist ausgeschaltet und ändert nichts, solange du es nicht einschaltest.

1. In `public/index.html` den Block unter „PWA: zum Einschalten …“ einkommentieren.
2. Am Ende von `public/app.js` die Zeile mit `serviceWorker.register` einkommentieren.
3. Das Panel muss über HTTPS erreichbar sein, z. B. hinter einem Reverse-Proxy. Nur auf `localhost` geht es auch ohne.

Der Service Worker legt nur die Oberfläche (Seite, Skript, Stil, Symbole) ab und lädt sie bevorzugt aus dem Netz. Anfragen an `/api/` landen nie im Zwischenspeicher. Die Symbole entstehen mit `node scripts/make-icons.mjs`.

Nicht auf einem echten Gerät geprüft.
