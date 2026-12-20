// Unpacking hostile archives: links, paths out of the folder, bombs. Archives are built byte by byte (ustar) so
// that entry types bsdtar would never write itself are possible.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('../server/files');

function ustar(entries) {
  const blocks = [];
  for (const e of entries) {
    const h = Buffer.alloc(512);
    const body = Buffer.from(e.body || '');
    h.write(e.name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write('        ', 148); h.write(e.type || '0', 156); if (e.link) h.write(e.link, 157);
    h.write('ustar\0', 257); h.write('00', 263);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h);
    if (body.length) blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mxbp-x-'));
const make = (entries, name = 'a.tar') => { const d = tmp(); const f = path.join(d, name); fs.writeFileSync(f, ustar(entries)); return { d, f, out: path.join(d, 'out') }; };

test('extract: an ordinary archive still unpacks', async () => {
  const a = make([{ name: 'Pack/', type: '5' }, { name: 'Pack/Track.pkz', body: 'hello' }]);
  await files.extract(a.f, a.out);
  assert.equal(fs.readFileSync(path.join(a.out, 'Pack', 'Track.pkz'), 'utf8'), 'hello');
});

test('extract: a symbolic link in the archive is refused and nothing is left pointing outside', async () => {
  const secret = path.join(tmp(), 'secret.txt');
  fs.writeFileSync(secret, 'geheim');
  const a = make([{ name: 'mod/readme', type: '2', link: secret }, { name: 'mod/ok.pkz', body: 'x' }]);
  await assert.rejects(files.extract(a.f, a.out), /Entpacken abgelehnt/);
  // and whatever the listing check would have missed is caught after unpacking
  fs.mkdirSync(a.out, { recursive: true });
  assert.ok(!fs.existsSync(path.join(a.out, 'mod', 'readme')) || fs.lstatSync(path.join(a.out, 'mod', 'readme')).isSymbolicLink() === false);
});

test('extract: links="inside" allows a link within the folder, not one that leaves it', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const ok = make([{ name: 'real.txt', body: 'x' }, { name: 'alias.txt', type: '2', link: 'real.txt' }]);
  await files.extract(ok.f, ok.out, { links: 'inside' });
  assert.ok(fs.lstatSync(path.join(ok.out, 'alias.txt')).isSymbolicLink());
  const bad = make([{ name: 'alias.txt', type: '2', link: path.join(os.tmpdir(), 'irgendwo') }]);
  await assert.rejects(files.extract(bad.f, bad.out, { links: 'inside' }), /abgelehnt/);
});

test('extract: hard links, paths with .. and absolute paths are refused', async () => {
  const hard = make([{ name: 'a.txt', body: 'x' }, { name: 'b.txt', type: '1', link: 'a.txt' }]);
  await assert.rejects(files.extract(hard.f, hard.out), /abgelehnt/);
  const up = make([{ name: '../evil.txt', body: 'x' }]);
  await assert.rejects(files.extract(up.f, up.out), /abgelehnt/);
  assert.ok(!fs.existsSync(path.join(up.d, 'evil.txt')));
  const abs = make([{ name: '/tmp/evil-abs.txt', body: 'x' }]);
  await assert.rejects(files.extract(abs.f, abs.out), /abgelehnt/);
});

test('extract: too many files and a size beyond the free disk space are refused before unpacking', async () => {
  const many = make(Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.txt`, body: 'x' })));
  await assert.rejects(files.extract(many.f, many.out, { limits: { maxFiles: 10, maxBytes: 1e9, reserve: 0 } }), /mehr als 10 Dateien/);
  assert.ok(!fs.existsSync(many.out) || fs.readdirSync(many.out).length === 0);
  const big = make([{ name: 'big.bin', body: 'x'.repeat(5000) }]);
  await assert.rejects(files.extract(big.f, big.out, { limits: { maxFiles: 10, maxBytes: 1000, reserve: 0 } }), /Platz/);
  assert.ok(!fs.existsSync(path.join(big.out, 'big.bin')));
});

test('extract: a damaged archive still gives the German "beschädigt" message', async () => {
  const d = tmp(); const f = path.join(d, 'kaputt.zip');
  fs.writeFileSync(f, 'das ist kein archiv');
  await assert.rejects(files.extract(f, path.join(d, 'o')), /beschädigt|kein ZIP|fehlgeschlagen/);
});
