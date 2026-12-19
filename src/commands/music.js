// Music commands. `lyrics <song>`: lyrics from LRCLIB, with a menu to switch between matching
// songs and ◀ ▶ through long lyrics. (Karaoke with the synced lyrics is planned for later.)
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } from 'discord.js';
import { reply, COLORS } from '../util.js';
import { searchLyrics, pageLyrics } from '../features/lyrics.js';

const IDLE_MS = 5 * 60_000;
const COOLDOWN_MS = 4000;
const lastUse = new Map();

const mmss = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : null);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function lyrics(ctx) {
  const query = ctx.args.join(' ').trim();
  if (!query) return reply(ctx.msg, 'warn', `Which song? \`${ctx.prefix} lyrics <song>\`, or \`${ctx.prefix} lyrics <song> - <artist>\` to be exact.`);
  const wait = (lastUse.get(ctx.msg.author.id) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return reply(ctx.msg, 'warn', `One sec, try again in ${Math.ceil(wait / 1000)}s.`);
  lastUse.set(ctx.msg.author.id, Date.now());

  ctx.msg.channel.sendTyping().catch(() => {});
  let songs, via;
  try {
    ({ songs, via } = await searchLyrics(query.slice(0, 300)));
  } catch (e) {
    if (e.friendly) return reply(ctx.msg, 'bad', e.message);
    return reply(ctx.msg, 'bad', 'The lyrics site isn\'t answering right now, try again in a bit.');
  }
  if (!songs.length) return reply(ctx.msg, 'warn', `No lyrics found for **${cut(query, 100)}**. Try \`${ctx.prefix} lyrics <song> - <artist>\`.`);

  let song = 0;
  let page = 0;
  let pages = [];
  const load = () => {
    const s = songs[song];
    pages = s.instrumental || !s.plain.trim() ? ['*This one\'s instrumental, no lyrics.* 🎶'] : pageLyrics(s.plain);
    page = 0;
  };
  load();

  const embed = () => {
    const s = songs[song];
    const meta = [s.album && s.album !== s.track ? s.album : null, mmss(s.duration)].filter(Boolean).join(' · ');
    return new EmbedBuilder()
      .setColor(COLORS.frost)
      .setAuthor({ name: cut(s.artist, 250) })
      .setTitle(cut(s.track, 250))
      .setDescription(pages[page])
      .setURL(s.url ?? null)
      .setFooter({ text: [via && song === 0 ? `from your link: ${cut(via, 60)}` : null, meta, `Lyrics from ${s.source}`, pages.length > 1 ? `Page ${page + 1}/${pages.length}` : null].filter(Boolean).join(' · ') });
  };
  const rows = (disabled = false) => {
    const out = [];
    if (songs.length > 1) {
      out.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId('song')
        .setPlaceholder('Not this one? Pick another match…')
        .setDisabled(disabled)
        .addOptions(songs.map((s, i) => ({
          label: cut(s.track, 100),
          description: cut([s.artist, mmss(s.duration)].filter(Boolean).join(' · '), 100),
          value: String(i),
          default: i === song,
        })))));
    }
    if (pages.length > 1) {
      out.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('prev').setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === 0),
        new ButtonBuilder().setCustomId('pos').setLabel(`${page + 1} / ${pages.length}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
        new ButtonBuilder().setCustomId('next').setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === pages.length - 1),
      ));
    }
    return out;
  };

  const sent = await ctx.msg.reply({ embeds: [embed()], components: rows(), allowedMentions: { repliedUser: false } });
  if (songs.length < 2 && pages.length < 2) return sent;
  const collector = sent.createMessageComponentCollector({ idle: IDLE_MS });
  collector.on('collect', async (i) => {
    if (i.user.id !== ctx.msg.author.id) {
      return i.reply({ content: `This belongs to ${ctx.msg.author}. Run \`${ctx.prefix} lyrics\` yourself to get your own.`, ephemeral: true }).catch(() => {});
    }
    if (i.customId === 'prev') page = Math.max(0, page - 1);
    else if (i.customId === 'next') page = Math.min(pages.length - 1, page + 1);
    else if (i.customId === 'song') { song = Number(i.values[0]); load(); }
    await i.update({ embeds: [embed()], components: rows() }).catch(() => {});
  });
  collector.on('end', () => sent.edit({ components: rows(true) }).catch(() => {}));
  return sent;
}

export default [
  { name: 'lyrics', aliases: ['ly', 'lyric'], perm: null, usage: 'lyrics <song> [- artist | YouTube/Spotify link]', desc: 'Lyrics for a song or a YouTube/Spotify link (LRCLIB + VocaDB), with a menu to pick a different match', run: lyrics },
];
