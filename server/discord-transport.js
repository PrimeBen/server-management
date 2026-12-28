// Optional transport for the Discord bot: uses the npm package discord.js ONLY if it is installed (not a dependency of the panel).
// UNTESTED against the real library and real Discord: written from the discord.js v14 documentation. The tests only use fakes.
// Intents: Guilds only (slash commands, their choice lists and buttons need no message content).
const MISSING = 'Der Discord-Bot braucht das Paket discord.js: im Panel-Ordner `npm install discord.js` ausführen.';
const load = () => { try { return require('discord.js'); } catch { return null; } };
const installed = () => !!load();

// our interaction (see createBot) from a discord.js interaction
const normalize = i => ({
  type: i.isAutocomplete?.() ? 'autocomplete' : i.isButton?.() ? 'button' : 'command',
  user: { id: i.user?.id },
  roles: Array.isArray(i.member?.roles) ? i.member.roles : [...(i.member?.roles?.cache?.keys?.() || [])],
  name: i.commandName, sub: i.options?.getSubcommand?.(false) || '', options: { spiel: i.options?.getString?.('spiel') || '', sitzung: i.options?.getString?.('sitzung') || '', fahrer: i.options?.getString?.('fahrer') || '', spieler: i.options?.getString?.('spieler') || '', text: i.options?.getString?.('text') || '', aktion: i.options?.getString?.('aktion') || '', strecke: i.options?.getString?.('strecke') || '', name: i.options?.getString?.('name') || '' },
  customId: i.customId, channel: i.channelId,
});

async function connect({ token, onInteraction, commands }) {
  const djs = load();
  if (!djs) throw Object.assign(new Error(MISSING), { permanent: true });
  const { Client, GatewayIntentBits, REST, Routes } = djs;
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  client.on('error', e => console.error('[Panel] Discord-Bot: Client-Fehler:', String(e?.message || e).split(token).join('…').slice(0, 300))); // without a permanent listener one gateway error would crash the panel
  client.on('interactionCreate', async i => {
    let slow = null, deferring = null;
    try {
      if (i.isAutocomplete?.()) return void await i.respond((await onInteraction(normalize(i))).choices || []); // the list while typing
      if (!i.isChatInputCommand() && !i.isButton()) return;
      // Discord wants an answer within 3 seconds: acknowledge slow commands (start, stop, web lookups) ourselves after 2
      slow = setTimeout(() => { deferring = (i.isButton() ? i.deferUpdate() : i.deferReply()).catch(() => {}); }, 2000);
      const r = await onInteraction(normalize(i));
      clearTimeout(slow);
      await deferring;
      const body = { content: String(r.content ?? '').slice(0, 1990), components: r.components || [], allowedMentions: { parse: [] }, ...(r.ephemeral ? { flags: 64 } : {}) };
      // the automatic deferReply was public: a private answer replaces it, an edit would stay visible to everyone
      if (deferring && r.ephemeral && !i.isButton()) { await i.deleteReply(); await i.followUp(body); }
      else if (deferring) await (i.isButton() && !r.update ? i.followUp(body) : i.editReply(body));
      else await (i.isButton() && r.update ? i.update(body) : i.reply(body));
    } catch (e) { clearTimeout(slow); console.error(`[Panel] Discord-Bot: Antwort nicht gesendet (${e?.code ?? ''}): ${String(e?.message || e).slice(0, 200)}`); } // a timed-out interaction must not crash the panel
  });
  const ready = new Promise((ok, no) => { client.once(djs.Events?.ClientReady || 'ready', ok); client.once('error', no); });
  ready.catch(() => {}); // a rejection while login is still pending would otherwise be unhandled
  try {
    try { await client.login(token); } catch (e) { if (e?.code === 'TokenInvalid' || /invalid token/i.test(e?.message || '')) e.permanent = true; throw e; } // retrying a bad token only gets the IP rate-limited
    let t;
    await Promise.race([ready, new Promise((_, no) => { t = setTimeout(() => no(new Error('Discord antwortet nicht (Zeitüberschreitung)')), 30000); })]).finally(() => clearTimeout(t));
    // global application commands (can take a while to show up in Discord); no DMs: the channel restriction cannot work there
    await new REST({ version: '10' }).setToken(token).put(Routes.applicationCommands(client.user.id), { body: commands.map(c => ({ ...c, dm_permission: false })) });
  } catch (e) { await client.destroy().catch(() => {}); throw e; } // else every retry leaves one more live client answering the same commands
  // Posts into one channel and returns the message id; needs "Send Messages" (and "Embed Links" for embeds) there. No mentions.
  const channel = async id => {
    const ch = await client.channels.fetch(id);
    if (!ch?.isTextBased?.() || typeof ch.send !== 'function') throw new Error('Der Kanal ist kein Textkanal oder der Bot sieht ihn nicht');
    return ch;
  };
  const body = p => ({ ...(typeof p === 'string' ? { content: p.slice(0, 300) } : p), allowedMentions: { parse: [] } });
  const send = async (channelId, payload) => (await (await channel(channelId)).send(body(payload))).id;
  const edit = async (channelId, messageId, payload) => (await (await channel(channelId)).messages.fetch(messageId)).edit(body(payload));
  const remove = async (channelId, messageId) => (await (await channel(channelId)).messages.fetch(messageId)).delete(); // only the bot's own messages
  return { send, edit, remove, destroy: async () => { await client.destroy(); } };
}

module.exports = { connect, installed, normalize, MISSING };
