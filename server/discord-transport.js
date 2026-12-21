// Optional transport for the Discord bot: uses the npm package discord.js ONLY if it is installed (not a dependency of the panel).
// UNTESTED against the real library and real Discord: written from the discord.js v14 documentation. The tests only use fakes.
// Intents: Guilds only (slash commands and buttons need no message content).
const MISSING = 'Der Discord-Bot braucht das Paket discord.js: im Panel-Ordner `npm install discord.js` ausführen.';
const load = () => { try { return require('discord.js'); } catch { return null; } };
const installed = () => !!load();

// our interaction (see createBot) from a discord.js interaction
const normalize = i => ({
  type: i.isButton?.() ? 'button' : 'command',
  user: { id: i.user?.id },
  roles: Array.isArray(i.member?.roles) ? i.member.roles : [...(i.member?.roles?.cache?.keys?.() || [])],
  name: i.commandName, sub: i.options?.getSubcommand?.(false) || '', options: { spiel: i.options?.getString?.('spiel') || '', sitzung: i.options?.getString?.('sitzung') || '', fahrer: i.options?.getString?.('fahrer') || '', text: i.options?.getString?.('text') || '' },
  customId: i.customId, channel: i.channelId,
});

async function connect({ token, onInteraction, commands }) {
  const djs = load();
  if (!djs) throw Object.assign(new Error(MISSING), { permanent: true });
  const { Client, GatewayIntentBits, REST, Routes } = djs;
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  client.on('interactionCreate', async i => {
    try {
      if (!i.isChatInputCommand() && !i.isButton()) return;
      const r = await onInteraction(normalize(i));
      const body = { content: r.content, components: r.components || [], allowedMentions: { parse: [] }, ...(r.ephemeral ? { flags: 64 } : {}) };
      await (i.isButton() && r.update ? i.update(body) : i.reply(body));
    } catch { /* an interaction that timed out must not crash the panel */ }
  });
  const ready = new Promise((ok, no) => { client.once('ready', ok); client.once('error', no); });
  await client.login(token);
  await ready;
  // global application commands (can take a while to show up in Discord)
  await new REST({ version: '10' }).setToken(token).put(Routes.applicationCommands(client.user.id), { body: commands });
  // Posts into one channel (the status channel). Needs "Send Messages" there; no mentions.
  const send = async (channelId, text) => {
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.() || typeof ch.send !== 'function') throw new Error('Der Kanal ist kein Textkanal oder der Bot sieht ihn nicht');
    await ch.send({ content: String(text).slice(0, 300), allowedMentions: { parse: [] } });
  };
  return { send, destroy: async () => { await client.destroy(); } };
}

module.exports = { connect, installed, MISSING };
