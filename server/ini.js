const fs = require('fs');
// Minimal INI handling that keeps section/key order and unknown keys, so hand edits survive.

function parse(text) {
  const sections = [{ name: '', entries: [] }];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // comment lines stay as entries without value, so a save writes them back
    if (line.startsWith(';') || line.startsWith('#')) { sections.at(-1).entries.push([line, null]); continue; }
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) { sections.push({ name: sec[1].trim(), entries: [] }); continue; }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    sections.at(-1).entries.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()]);
  }
  return sections.filter((s, i) => i > 0 || s.entries.length);
}

function serialize(sections) {
  return sections
    .map(s => (s.name ? `[${s.name}]\n` : '') + s.entries.map(([k, v]) => (v === null ? k : `${k} = ${v}`)).join('\n'))
    .join('\n\n') + '\n';
}

const findSection = (ini, name) => ini.find(s => s.name.toLowerCase() === name.toLowerCase());

function get(ini, section, key) {
  const e = findSection(ini, section)?.entries.find(([k, v]) => v !== null && k.toLowerCase() === key.toLowerCase());
  return e ? e[1] : undefined;
}

// A line break in a value (track name, form field) would add lines, e.g. a second password.
const oneLine = v => String(v).replace(/[\r\n]+/g, ' ');
const name = v => oneLine(v).replace(/[[\]=]/g, '').trim();

function set(ini, section, key, value) {
  [section, key, value] = [name(section), name(key), oneLine(value)];
  if (!key) return;
  let s = findSection(ini, section);
  if (!s) { s = { name: section, entries: [] }; ini.push(s); }
  const e = s.entries.find(([k, v]) => v !== null && k.toLowerCase() === key.toLowerCase());
  if (e) {
    e[1] = String(value);
    // a second copy of the key further down (hand edit) would win in the game and undo this change
    s.entries = s.entries.filter(x => x === e || x[1] === null || x[0].toLowerCase() !== key.toLowerCase());
  } else s.entries.push([key, String(value)]);
}

function remove(ini, section, keyRegex) {
  const s = findSection(ini, section);
  if (s) s.entries = s.entries.filter(([k, v]) => v === null || !keyRegex.test(k));
}

const MAX_TRACKS = 10; // [event] track + [events] track2..track10

function getRotation(ini) {
  const out = [];
  const first = get(ini, 'event', 'track');
  if (first) out.push(first);
  for (let i = 2; i <= MAX_TRACKS; i++) {
    const t = get(ini, 'events', `track${i}`);
    if (t) out.push(t);
  }
  return out;
}

// Layout and paint of a track that stays in the rotation move with it to its new slot.
// renamed: { new name: old name } for a track that was replaced, it takes over the old one's settings.
function setRotation(ini, tracks, renamed = {}) {
  if (tracks.length > MAX_TRACKS) throw new Error(`Maximal ${MAX_TRACKS} Strecken möglich`);
  const keep = {};
  const first = get(ini, 'event', 'track');
  if (first) keep[first] = { layout: get(ini, 'event', 'track_layout'), paint: get(ini, 'event', 'track_paint') };
  for (let i = 2; i <= MAX_TRACKS; i++) {
    const t = get(ini, 'events', `track${i}`);
    if (t && !keep[t]) keep[t] = { layout: get(ini, 'events', `track${i}_layout`), paint: get(ini, 'events', `track${i}_paint`) };
  }
  for (const [to, was] of Object.entries(renamed)) if (Object.hasOwn(keep, was) && !Object.hasOwn(keep, to)) keep[to] = keep[was];
  const old = t => (Object.hasOwn(keep, t) ? keep[t] : {});
  set(ini, 'event', 'track', tracks[0] ?? '');
  set(ini, 'event', 'track_layout', old(tracks[0]).layout ?? '');
  if (old(tracks[0]).paint || get(ini, 'event', 'track_paint') !== undefined) set(ini, 'event', 'track_paint', old(tracks[0]).paint ?? '');
  remove(ini, 'events', /^track\d+(_layout|_paint)?$/i);
  tracks.slice(1).forEach((t, i) => {
    set(ini, 'events', `track${i + 2}`, t);
    set(ini, 'events', `track${i + 2}_layout`, old(t).layout ?? '');
    if (old(t).paint) set(ini, 'events', `track${i + 2}_paint`, old(t).paint);
  });
  const ev = findSection(ini, 'events');
  if (ev && !ev.entries.length) ini.splice(ini.indexOf(ev), 1);
}

function defaultConfig({ name = 'MX Bikes Server', password = '', adminPassword = '', maxClients = 16 } = {}) {
  return parse(`
[connection]
name = ${name}
maxclient = ${maxClients}
password = ${password}
admin_password = ${adminPassword}
bandwidth = 2
max_ping = 0
MOTD = Viel Spaß beim Fahren

[event]
name = Training
track =
track_layout =
tracks_shuffle = 0
category =
allowed_bikes =

[weather]
realistic = 0
conditions = 0
temperature = 22
track_conditions = 0

[race]
open_practice = 1
practice_length = 20
race_length_format = 0
race_length = 100
restart_delay = 300
`);
}

// The game is a Windows program and reads its config as ANSI (Windows-1252, ~latin1), so umlauts
// are written as latin1. Older files written as UTF-8 are still read correctly.
function readFile(p) {
  const buf = fs.readFileSync(p);
  const utf8 = buf.toString('utf8');
  return parse(utf8.includes('�') ? buf.toString('latin1') : utf8);
}

// Changes one key in the raw text and leaves every other line (comments, spacing, line endings) as it was.
// For the game's own files, which our parser would reformat.
function patch(text, section, key, value) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let cur = '', secAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const sec = t.match(/^\[(.+)\]$/);
    if (sec) { cur = sec[1].trim().toLowerCase(); if (cur === section.toLowerCase()) secAt = i; continue; }
    if (cur === section.toLowerCase() && t.split('=')[0].trim().toLowerCase() === key.toLowerCase() && t.includes('=')) {
      lines[i] = `${key}=${value}`;
      return lines.join(nl);
    }
  }
  if (secAt >= 0) lines.splice(secAt + 1, 0, `${key}=${value}`);
  else lines.push(`[${section}]`, `${key}=${value}`);
  return lines.join(nl);
}

// The game reads the file as latin1: characters outside it become "?" (Buffer would keep only the low byte: "€" -> "¬").
const latin1 = t => t.replace(/[^\u0000-\u00ff]/gu, '?');
// Temp file and rename, so a full disk or a crash mid-write can't leave half a file. The file keeps its mode.
function replaceFile(p, data) {
  const tmp = p + '.tmp';
  try {
    fs.writeFileSync(tmp, data);
    try { fs.chmodSync(tmp, fs.statSync(p).mode & 0o777); } catch {} // no old file yet, or no chmod here
    fs.renameSync(tmp, p);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
const writeFile = (p, sections) => replaceFile(p, Buffer.from(latin1(serialize(sections)), 'latin1'));

module.exports = { patch, readFile, writeFile, replaceFile, parse, serialize, get, set, remove, getRotation, setRotation, defaultConfig, MAX_TRACKS };
