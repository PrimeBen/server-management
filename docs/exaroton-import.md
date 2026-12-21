# Von Exaroton umziehen

Auf der Minecraft-Seite „Import“ nimmt das Panel die **Welt** und die **Config-Dateien der Mods** aus einer ZIP. Mehr nicht.

## So geht es

1. Bei Exaroton unter „Dateien“ den Ordner `world` und den Ordner `config` herunterladen (oder den ganzen Server). Du kannst beide in eine ZIP packen.
2. Im Panel: Minecraft → Import → ZIP wählen → „Prüfen“. Der Server muss aus sein.
3. Das Panel zeigt, was es gefunden hat: die Welt mit ihrer Minecraft-Version und die Zahl der Config-Dateien. Haken setzen oder entfernen, dann „Importieren“.
4. Die Mods selbst installierst du auf der Seite „Mods“ (gleiche Mods wie bei Exaroton), sonst haben die Configs nichts, was sie liest. Dann den Server starten.

## Was passiert

- Die Welt ersetzt die jetzige komplett (`world`, `world_nether`, `world_the_end`, je nach `level-name`). Vorher macht das Panel ein Backup mit dem Namen `…vor-import…`. Es liegt unter „Backups“ und bleibt, bis du es löschst.
- Config-Dateien kommen in `config/`. Gleich benannte Dateien werden überschrieben, andere bleiben. **Dafür gibt es kein Backup.**
- Nicht übernommen werden `mods/`, `defaultconfigs/`, `server.properties`, `ops.json`, `whitelist.json`, `banned-*.json` und alles andere.
- Ist die Welt von einer neueren Minecraft-Version als dein Server, warnt das Panel: Eine neuere Welt lässt sich nicht öffnen. Ist sie älter, wird sie beim ersten Start umgewandelt und lässt sich dann nicht mehr mit der alten Version öffnen.

## Was die ZIP enthalten darf

Das Panel sucht bis drei Ordner tief nach einem Ordner mit `level.dat` (Welt) und nach einem Ordner `config`. Eine ZIP, die nur die Dateien aus `config` enthält, geht auch. Die ZIP darf höchstens 4 GB groß sein. Verknüpfungen in der ZIP lehnt das Panel ab.
