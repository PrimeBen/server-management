// The page script must at least parse: a duplicate "const" made the whole page empty once and no other test noticed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

test('public/app.js parses without errors', () => {
  const file = path.join(__dirname, '..', 'public', 'app.js');
  assert.doesNotThrow(() => new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }));
});
