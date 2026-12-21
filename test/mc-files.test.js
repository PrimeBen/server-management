const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const tmp = require('./tmp');
const { create } = require('../server/games/mc-files');

const root = tmp('mxbp-mcf-');
let running = false;
const f = create({ serverDir: () => root, proc: { status: () => ({ running }) } });
const put = (rel, data = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const upload = data => { const d = tmp('mxbp-mcf-up-'); const p = path.join(d, 'u'); fs.writeFileSync(p, data); return p; };

test('list: folders first, hidden staging folders left out, sizes', () => {
  put('b.txt', '12345'); put('a/x.json'); put('.import/y'); put('.cache/z');
  const l = f.list('');
  assert.deepStrictEqual(l.entries.map(e => e.name), ['.cache', 'a', 'b.txt']);
  assert.strictEqual(l.entries.find(e => e.name === 'b.txt').size, 5);
  assert.deepStrictEqual(f.list('a').entries.map(e => e.name), ['x.json']);
  assert.throws(() => f.list('nope'), /nicht gefunden/);
  assert.throws(() => f.list('b.txt'), /kein Ordner/);
});

test('paths that leave the server folder are refused', () => {
  for (const p of ['..', '../x', 'a/../../x', '/etc', 'C:/Windows', 'a\\..\\..\\x', 'a\0b']) {
    assert.throws(() => f.list(p), /Ungültiger Pfad/, p);
    assert.throws(() => f.file(p), /Ungültiger Pfad/, p);
    assert.throws(() => f.remove(p), /Ungültiger Pfad|Stoppe/, p);
  }
  assert.throws(() => f.remove(''), /Ungültiger Pfad/); // never the server folder itself
  assert.throws(() => f.put('a', '../evil', upload('x')), /Ungültiger Dateiname/);
  assert.throws(() => f.put('a', 'sub/evil', upload('x')), /Ungültiger Dateiname/);
});

test('links are refused', { skip: process.platform === 'win32' ? 'symlinks need rights on Windows' : false }, () => {
  const outside = tmp('mxbp-mcf-out-'); fs.writeFileSync(path.join(outside, 's'), 'secret');
  fs.symlinkSync(outside, path.join(root, 'link'));
  assert.throws(() => f.list('link'), /Verknüpfungen/);
  assert.throws(() => f.file('link/s'), /Verknüpfungen/);
  assert.ok(!f.list('').entries.some(e => e.name === 'link'));
});

test('download path, upload replaces a file, mkdir, delete; changes need a stopped server', () => {
  assert.strictEqual(f.file('b.txt'), path.join(root, 'b.txt'));
  assert.throws(() => f.file('a'), /nicht gefunden/);
  f.put('a', 'x.json', upload('new'));
  assert.strictEqual(fs.readFileSync(path.join(root, 'a', 'x.json'), 'utf8'), 'new');
  assert.throws(() => f.put('', 'a', upload('x')), /Ordner mit diesem Namen/);
  f.mkdir('a', 'sub');
  assert.ok(fs.statSync(path.join(root, 'a', 'sub')).isDirectory());
  assert.throws(() => f.mkdir('a', 'sub'), /schon/);
  running = true;
  assert.throws(() => f.remove('a'), /Stoppe/);
  assert.throws(() => f.put('a', 'q', upload('x')), /Stoppe/);
  running = false;
  f.remove('a');
  assert.ok(!fs.existsSync(path.join(root, 'a')));
});

test('the panel staging folders are not reachable by path', () => {
  put('.import/y');
  for (const p of ['.import', '.import/y', '.wiederherstellung']) {
    assert.throws(() => f.list(p), /Ungültiger Pfad/, p);
    assert.throws(() => f.remove(p), /Ungültiger Pfad|Stoppe/, p);
  }
});
