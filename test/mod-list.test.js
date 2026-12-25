const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mxb = require('../server/mxbmods');

test('mod list: an old list comes at once, without waiting for the site', { timeout: 5000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-'));
  const file = path.join(dir, 'tracks.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 1, title: 'Alt' }]));
  fs.utimesSync(file, new Date(0), new Date(0));
  const real = global.fetch;
  let fail;
  global.fetch = () => new Promise((_, reject) => { fail = reject; }); // the site does not answer
  try {
    assert.strictEqual((await mxb.list('track', dir))[0].title, 'Alt');
  } finally {
    fail?.(new Error('offline'));
    global.fetch = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
