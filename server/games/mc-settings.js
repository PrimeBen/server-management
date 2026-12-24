// Minecraft page "Welt & Regeln": world/game-rule/server.properties values with validation.
// Game rules are read from the world files (minimal read-only NBT parser) and changed only through the
// console (`gamerule`), never by writing level.dat. Everything typed is whitelisted: no raw text reaches the console.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// --- NBT (read only) ----------------------------------------------------
// shortcut: reader only, no writer; offline edits of level.dat are not supported, rules change via console while running.
function parseNbt(buf) {
  let b = buf;
  if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b, { maxOutputLength: 64 << 20 });
  let p = 0;
  const need = n => { if (p + n > b.length) throw new Error('NBT abgeschnitten'); };
  const str = () => { need(2); const n = b.readUInt16BE(p); p += 2; need(n); const s = b.toString('utf8', p, p + n); p += n; return s; };
  const num = (n, f) => () => { need(n); const v = b[f](p); p += n; return v; };
  const readers = {
    1: num(1, 'readInt8'), 2: num(2, 'readInt16BE'), 3: num(4, 'readInt32BE'), 4: num(8, 'readBigInt64BE'),
    5: num(4, 'readFloatBE'), 6: num(8, 'readDoubleBE'), 8: str,
  };
  const arr = size => () => { need(4); const n = b.readInt32BE(p); p += 4; if (n < 0) throw new Error('NBT ungültig'); need(n * size); const o = []; for (let i = 0; i < n; i++) { o.push(size === 1 ? b.readInt8(p) : size === 4 ? b.readInt32BE(p) : b.readBigInt64BE(p)); p += size; } return o; };
  readers[7] = arr(1); readers[11] = arr(4); readers[12] = arr(8);
  const read = (type, depth) => {
    if (depth > 64) throw new Error('NBT zu tief');
    if (type === 9) {
      need(5); const t = b[p]; const n = b.readInt32BE(p + 1); p += 5;
      if (n < 0 || (t === 0 && n > 0)) throw new Error('NBT ungültig');
      const o = []; for (let i = 0; i < n; i++) o.push(read(t, depth + 1)); return o;
    }
    if (type === 10) {
      const o = Object.create(null);
      for (;;) { need(1); const t = b[p++]; if (t === 0) return o; const k = str(); o[k] = read(t, depth + 1); }
    }
    if (!readers[type]) throw new Error('NBT ungültig');
    return readers[type]();
  };
  need(1);
  if (b[p++] !== 10) throw new Error('NBT ungültig');
  str();
  return read(10, 0);
}

// --- game rules ---------------------------------------------------------
// [key, type, default, old (pre 1.21.11) name: undefined = camelCase of key, null = does not exist before]
const B = true;
const RULES = [
  ['advance_time', 'bool', B, 'doDaylightCycle'], ['advance_weather', 'bool', B, 'doWeatherCycle'],
  ['allow_entering_nether_using_portals', 'bool', B, null], ['block_drops', 'bool', B, 'doTileDrops'],
  ['block_explosion_drop_decay', 'bool', B], ['command_block_output', 'bool', B], ['command_blocks_work', 'bool', B, null],
  ['drowning_damage', 'bool', B], ['elytra_movement_check', 'bool', B, null], ['ender_pearls_vanish_on_death', 'bool', B],
  ['entity_drops', 'bool', B, 'doEntityDrops'], ['fall_damage', 'bool', B], ['fire_damage', 'bool', B],
  ['fire_spread_radius_around_player', 'int', 128, null], ['forgive_dead_players', 'bool', B], ['freeze_damage', 'bool', B],
  ['global_sound_events', 'bool', B], ['immediate_respawn', 'bool', false, 'doImmediateRespawn'], ['keep_inventory', 'bool', false],
  ['lava_source_conversion', 'bool', false], ['limited_crafting', 'bool', false, 'doLimitedCrafting'], ['locator_bar', 'bool', B],
  ['log_admin_commands', 'bool', B], ['max_block_modifications', 'int', 32768, null], ['max_command_forks', 'int', 65536, 'maxCommandForkCount'],
  ['max_command_sequence_length', 'int', 65536, 'maxCommandChainLength'], ['max_entity_cramming', 'int', 24],
  ['max_snow_accumulation_height', 'int', 1, 'snowAccumulationHeight'], ['mob_drops', 'bool', B, 'doMobLoot'],
  ['mob_explosion_drop_decay', 'bool', B], ['mob_griefing', 'bool', B], ['natural_health_regeneration', 'bool', B, 'naturalRegeneration'],
  ['player_movement_check', 'bool', B, null], ['players_nether_portal_creative_delay', 'int', 0], ['players_nether_portal_default_delay', 'int', 80],
  ['players_sleeping_percentage', 'int', 100], ['projectiles_can_break_blocks', 'bool', B, null], ['pvp', 'bool', B, null],
  ['raids', 'bool', B, null], ['random_tick_speed', 'int', 3], ['reduced_debug_info', 'bool', false], ['respawn_radius', 'int', 10, 'spawnRadius'],
  ['send_command_feedback', 'bool', B], ['show_advancement_messages', 'bool', B, 'announceAdvancements'], ['show_death_messages', 'bool', B],
  ['spawn_mobs', 'bool', B, 'doMobSpawning'], ['spawn_monsters', 'bool', B, null], ['spawn_patrols', 'bool', B, 'doPatrolSpawning'],
  ['spawn_phantoms', 'bool', B, 'doInsomnia'], ['spawn_wandering_traders', 'bool', B, 'doTraderSpawning'], ['spawn_wardens', 'bool', B, 'doWardenSpawning'],
  ['spawner_blocks_work', 'bool', B, null], ['spectators_generate_chunks', 'bool', B], ['spread_vines', 'bool', B, 'doVinesSpread'],
  ['tnt_explodes', 'bool', B], ['tnt_explosion_drop_decay', 'bool', false], ['universal_anger', 'bool', false], ['water_source_conversion', 'bool', B],
].map(([key, type, def, old]) => ({ key, type, def, old: old === undefined ? key.replace(/_(\w)/g, (_, c) => c.toUpperCase()) : old }));
const RULE = Object.fromEntries(RULES.map(r => [r.key, r]));
const OLD_TO_KEY = Object.fromEntries(RULES.filter(r => r.old).map(r => [r.old, r.key]));
const INT_MAX = 2147483647;

// 1.21.11 and 26.x use snake_case rule names, older versions camelCase. Unknown version = modern.
function modernNames(v) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(v || ''));
  if (!m) return true;
  const [a, b, c] = [+m[1], +m[2], +(m[3] || 0)];
  return a >= 26 || (a === 1 && (b > 21 || (b === 21 && c >= 11)));
}

const normKey = k => { const s = String(k).replace(/^minecraft:/, ''); return RULE[s] ? s : OLD_TO_KEY[s]; };
function normValue(rule, v) {
  if (typeof v === 'bigint') v = Number(v);
  if (rule.type === 'bool') return v === true || v === 1 || v === 'true';
  const n = Number(v);
  return Number.isInteger(n) ? n : rule.def;
}

// --- files --------------------------------------------------------------

function create({ serverDir, readProps, parseProps, patchProps, writeProps, proc, state }) {
  const props = () => parseProps(readProps());
  const levelDir = () => {
    const dir = path.resolve(serverDir(), props()['level-name'] || 'world'), rel = path.relative(serverDir(), dir);
    return !rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === '..' ? path.join(serverDir(), 'world') : dir; // as worldFolders()
  };
  const tryNbt = f => { try { return parseNbt(fs.readFileSync(f)); } catch { return null; } };
  const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

  // 26.x: world/data/minecraft/*.dat (root may or may not wrap in `data`); before: level.dat -> Data
  function readWorld() {
    const ld = path.join(levelDir(), 'level.dat');
    const root = tryNbt(ld);
    const data = root && (root.Data || root);
    const sub = name => { const r = tryNbt(path.join(levelDir(), 'data', 'minecraft', name)); return r && (r.data || r); };
    const rulesRaw = sub('game_rules.dat') || (data && (data.game_rules || data.GameRules)) || null;
    const gen = sub('world_gen_settings.dat') || (data && (data.WorldGenSettings || data.world_gen_settings)) || null;
    const rules = {};
    for (const [k, v] of Object.entries(rulesRaw || {})) { const key = normKey(k); if (key) rules[key] = normValue(RULE[key], v); }
    const dp = data && (data.DataPacks || data.data_packs) || {};
    const strs = a => (Array.isArray(a) ? a.filter(x => typeof x === 'string') : []);
    return {
      exists: !!root, savedAt: mtime(ld) || null, rules, hasRules: !!rulesRaw,
      seed: gen && gen.seed !== undefined ? String(gen.seed) : null,
      bonusChest: gen && gen.bonus_chest !== undefined ? !!Number(gen.bonus_chest) : null,
      features: strs(data && data.enabled_features),
      datapacks: { enabled: strs(dp.Enabled), disabled: strs(dp.Disabled) },
    };
  }

  // values applied live since the world was last saved to disk (level.dat is only written on save)
  const live = new Map();
  proc.events.on('status', () => live.clear());

  // --- server.properties ------------------------------------------------
  const P = (group, key, label, help, type, extra = {}) => ({ group, key, label, help, type, ...extra });
  const PROPS = [
    P('world', 'hardcore', 'Hardcore', 'Ein Leben, danach Zuschauermodus. Wirkt nur bei einer neuen Welt.', 'bool'),
    P('world', 'difficulty', 'Schwierigkeit', 'Gilt ab dem nächsten Start.', 'enum', { options: [['peaceful', 'Friedlich'], ['easy', 'Leicht'], ['normal', 'Normal'], ['hard', 'Schwer']] }),
    P('world', 'generate-structures', 'Strukturen generieren', 'Dörfer, Festungen und mehr. Wirkt nur auf neu erzeugte Chunks.', 'bool'),
    P('world', 'level-seed', 'Seed', 'Nur änderbar, solange es noch keine Welt gibt.', 'text', { max: 128 }),
    P('server', 'enforce-whitelist', 'Whitelist erzwingen', 'Wirft Spieler raus, die nicht (mehr) auf der Whitelist stehen. Die Whitelist selbst schaltest du unter „Einstellungen“.', 'bool'),
    P('server', 'force-gamemode', 'Spielmodus erzwingen', 'Setzt Spieler beim Beitritt auf den Standard-Spielmodus.', 'bool'),
    P('server', 'op-permission-level', 'Rechtestufe der Operatoren', '1 = Spawn-Schutz umgehen, 2 = Befehlsblöcke und Cheats, 3 = Spieler verwalten, 4 = alles.', 'int', { min: 1, max: 4 }),
    P('server', 'player-idle-timeout', 'Inaktive Spieler kicken (Minuten)', '0 = nie.', 'int', { min: 0, max: 100000 }),
    P('server', 'enforce-secure-profile', 'Signierte Chat-Nachrichten verlangen', 'Aus, wenn Spieler mit Mods oder Proxys sonst nicht beitreten können.', 'bool'),
    P('server', 'hide-online-players', 'Spielerliste verbergen', 'Die Serverliste zeigt dann nur die Zahl, keine Namen.', 'bool'),
    P('server', 'enable-status', 'In der Serverliste erscheinen', 'Aus: der Server antwortet nicht auf die Statusabfrage der Serverliste.', 'bool'),
    P('mobs', 'spawn-animals', 'Tiere spawnen', '', 'bool'),
    P('mobs', 'spawn-monsters', 'Monster spawnen', '', 'bool'),
    P('mobs', 'spawn-npcs', 'Dorfbewohner spawnen', '', 'bool'),
    P('mobs', 'allow-nether', 'Nether erlauben', '', 'bool'),
    P('perf', 'max-world-size', 'Maximale Weltgröße (Radius in Blöcken)', 'Die Weltgrenze, höchstens 29999984.', 'int', { min: 1, max: 29999984 }),
    P('perf', 'entity-broadcast-range-percentage', 'Sichtweite für Entitäten (%)', 'Weniger spart Netzwerk und CPU. Standard 100.', 'int', { min: 10, max: 1000 }),
    P('perf', 'network-compression-threshold', 'Netzwerk-Kompression ab (Bytes)', '-1 = aus, 0 = alles komprimieren. Standard 256.', 'int', { min: -1, max: 65535 }),
    P('perf', 'rate-limit', 'Pakete pro Sekunde und Spieler', '0 = unbegrenzt.', 'int', { min: 0, max: 100000 }),
  ];
  const PROP = Object.fromEntries(PROPS.map(f => [f.key, f]));
  const PROP_DEFAULT = {
    hardcore: 'false', difficulty: 'easy', 'generate-structures': 'true', 'level-seed': '', 'enforce-whitelist': 'false', 'force-gamemode': 'false',
    'op-permission-level': '4', 'player-idle-timeout': '0', 'enforce-secure-profile': 'true', 'hide-online-players': 'false', 'enable-status': 'true',
    'spawn-animals': 'true', 'spawn-monsters': 'true', 'spawn-npcs': 'true', 'allow-nether': 'true', 'max-world-size': '29999984',
    'entity-broadcast-range-percentage': '100', 'network-compression-threshold': '256', 'rate-limit': '0',
  };

  const clean = s => String(s).replace(/[\u0000-\u001f\u007f]/g, '');
  function checkProp(f, v, worldExists) {
    if (f.type === 'bool') {
      if (v !== true && v !== false && v !== 'true' && v !== 'false') throw new Error(`${f.label}: ungültiger Wert`);
      return String(v);
    }
    if (f.type === 'enum') {
      if (!f.options.some(([o]) => o === v)) throw new Error(`${f.label}: ungültiger Wert`);
      return v;
    }
    if (f.type === 'int') {
      const n = typeof v === 'number' ? v : /^-?\d{1,10}$/.test(String(v).trim()) ? Number(v) : NaN;
      if (!Number.isInteger(n) || n < f.min || n > f.max) throw new Error(`${f.label}: bitte eine Zahl von ${f.min} bis ${f.max}`);
      return String(n);
    }
    if (worldExists) throw new Error('Der Seed lässt sich nicht mehr ändern, die Welt existiert schon');
    const s = clean(v);
    if (s.length > f.max) throw new Error(`${f.label}: höchstens ${f.max} Zeichen`);
    return s;
  }

  function view() {
    const w = readWorld();
    const p = { ...PROP_DEFAULT, ...props() };
    const s = state();
    const modern = modernNames(s.mcVersion);
    for (const [k, v] of live) w.rules[k] = v;
    const running = proc.status().running;
    return {
      running, version: s.mcVersion || '', world: { exists: w.exists, savedAt: w.savedAt, seed: w.seed, bonusChest: w.bonusChest, features: w.features, datapacks: w.datapacks },
      fields: PROPS.map(f => ({ ...f, value: f.key === 'level-seed' && w.seed !== null ? w.seed : p[f.key], locked: f.key === 'level-seed' && w.exists })),
      rules: RULES.map(r => ({
        key: r.key, type: r.type, def: r.def, value: r.key in w.rules ? w.rules[r.key] : r.def, known: r.key in w.rules,
        available: modern || !!r.old,
      })),
      rulesNote: w.hasRules ? '' : 'Die Welt wurde noch nicht gespeichert: gezeigt werden Standardwerte.',
    };
  }

  const dpName = /^[\w.\-:/ +]{1,100}$/;
  function save(body = {}) {
    const out = {};
    const world = readWorld();
    const wantRules = body.rules && typeof body.rules === 'object' ? Object.keys(body.rules).length : 0;
    if ((wantRules || body.datapack) && !proc.status().running) throw new Error('Spielregeln und Datapacks lassen sich nur ändern, solange der Server läuft'); // before anything is written
    if (body.props && typeof body.props === 'object') {
      const patch = {};
      for (const [k, v] of Object.entries(body.props)) {
        if (!Object.hasOwn(PROP, k)) throw new Error(`Unbekannte Einstellung: ${clean(k).slice(0, 40)}`);
        patch[k] = checkProp(PROP[k], v, world.exists);
      }
      if (Object.keys(patch).length) {
        fs.mkdirSync(serverDir(), { recursive: true });
        writeProps(patchProps(readProps(), patch));
        out.props = Object.keys(patch).length;
      }
    }
    const rules = body.rules && typeof body.rules === 'object' ? Object.entries(body.rules) : [];
    const dp = body.datapack;
    if (rules.length) {
      const modern = modernNames(state().mcVersion);
      const cmds = rules.map(([k, v]) => {
        const r = Object.hasOwn(RULE, k) ? RULE[k] : null;
        if (!r) throw new Error(`Unbekannte Spielregel: ${clean(k).slice(0, 40)}`);
        if (!modern && !r.old) throw new Error(`${k} gibt es in dieser Minecraft-Version nicht`);
        let val;
        if (r.type === 'bool') {
          if (v !== true && v !== false && v !== 'true' && v !== 'false') throw new Error(`${k}: ungültiger Wert`);
          val = String(v);
        } else {
          const n = typeof v === 'number' ? v : /^\d{1,10}$/.test(String(v)) ? Number(v) : NaN;
          if (!Number.isInteger(n) || n < 0 || n > INT_MAX) throw new Error(`${k}: bitte eine Zahl von 0 bis ${INT_MAX}`);
          val = String(n);
        }
        return [r, val, `gamerule ${modern ? r.key : r.old} ${val}`];
      });
      for (const [r, val, cmd] of cmds) { proc.write(cmd); live.set(r.key, r.type === 'bool' ? val === 'true' : Number(val)); }
      proc.write('save-all');
      out.rules = cmds.length;
    }
    if (dp) {
      const { enabled, disabled } = world.datapacks;
      const name = String(dp.name || '');
      const on = dp.enable === true || dp.enable === 'true';
      if (!dpName.test(name) || ![...enabled, ...disabled].includes(name)) throw new Error('Unbekanntes Datapack');
      proc.write(`datapack ${on ? 'enable' : 'disable'} "${name}"`);
      out.datapack = true;
    }
    return out;
  }

  return { view, save };
}

module.exports = { create, parseNbt, RULES, modernNames };
