// Temp folder that is removed when the test process ends (tests used to leave thousands of them behind).
const fs = require('fs');
const os = require('os');
const path = require('path');
const dirs = [];
process.on('exit', () => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch {} } }); // best effort: a file still locked on Windows must not fail the run
module.exports = prefix => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; };
