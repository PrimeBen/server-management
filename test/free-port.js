// Asks the OS for a free TCP port (port 0) instead of guessing one: test files run in parallel and must not clash.
const net = require('net');
module.exports = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
