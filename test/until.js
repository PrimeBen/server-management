// Waits until fn() is truthy (polls every 5 ms) instead of sleeping a fixed time; fails after `ms`.
module.exports = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`until: Bedingung nicht erfüllt: ${fn}`);
    await new Promise(r => setTimeout(r, 5));
  }
};
