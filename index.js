const { Client, GatewayIntentBits, EmbedBuilder, PermissionFlagsBits } = require('discord.js');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildInvites,
  ],
});

// Cache zaproszeń: guildId -> Map(code -> invite)
const inviteCache = new Map();

// ────────────────────────────────────────────
// POMOCNICZE
// ────────────────────────────────────────────

/** Pobiera i cachuje zaproszenia dla danego serwera */
async function cacheInvites(guild) {
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    invites.forEach((inv) => map.set(inv.code, inv.uses));
    inviteCache.set(guild.id, map);
    return map;
  } catch (err) {
    console.error(`⚠️  Nie udało się pobrać zaproszeń dla serwera ${guild.name} (${guild.id}):`, err.message);
    return new Map();
  }
}

/** Porównuje stary i nowy cache, zwraca kod zaproszenia który właśnie został użyty */
function findUsedInvite(oldMap, newInvites) {
  for (const [code, invite] of newInvites) {
    const oldUses = oldMap.get(code) ?? 0;
    if (invite.uses > oldUses) return invite;
  }
  return null;
}

// ────────────────────────────────────────────
// EVENTY
// ────────────────────────────────────────────

client.once('ready', async () => {
  console.log(`✅  Zalogowano jako ${client.user.tag}`);

  // Cachuj zaproszenia na wszystkich serwerach
  for (const guild of client.guilds.cache.values()) {
    await cacheInvites(guild);
  }
  console.log(`📋  Zacachowano zaproszenia dla ${client.guilds.cache.size} serwera/serwerów`);
});

/** Gdy bot dołącza do nowego serwera – od razu cachuj */
client.on('guildCreate', async (guild) => {
  await cacheInvites(guild);
});

/** Gdy ktoś tworzy nowe zaproszenie – dodaj do cache */
client.on('inviteCreate', (invite) => {
  const cache = inviteCache.get(invite.guild.id) ?? new Map();
  cache.set(invite.code, invite.uses);
  inviteCache.set(invite.guild.id, cache);
});

/** Gdy zaproszenie zostanie usunięte – usuń z cache */
client.on('inviteDelete', (invite) => {
  const cache = inviteCache.get(invite.guild.id);
  if (cache) cache.delete(invite.code);
});

/** Główna logika – ktoś dołączył */
client.on('guildMemberAdd', async (member) => {
  const guild = member.guild;

  // Pobierz aktualny stan zaproszeń
  let currentInvites;
  try {
    currentInvites = await guild.invites.fetch();
  } catch (err) {
    console.error(`⚠️  Nie udało się pobrać zaproszeń przy dołączeniu członka (${guild.name}):`, err.message);
    return;
  }

  const oldCache = inviteCache.get(guild.id) ?? new Map();
  const usedInvite = findUsedInvite(oldCache, currentInvites);

  // Zaktualizuj cache
  const newCache = new Map();
  currentInvites.forEach((inv) => newCache.set(inv.code, inv.uses));
  inviteCache.set(guild.id, newCache);

  // ── Pobierz kanał do logów ──────────────────
  // Szukamy kanału o nazwie "invite-logs" lub "logi-zaproszen"
  const logChannel =
    guild.channels.cache.find(
      (c) =>
        c.isTextBased() &&
        (c.name === 'invite-logs' || c.name === 'logi-zaproszen' || c.name === 'invites'),
    ) ??
    // fallback: pierwszy kanał w którym bot może pisać
    guild.channels.cache.find(
      (c) =>
        c.isTextBased() &&
        c.permissionsFor(guild.members.me).has(PermissionFlagsBits.SendMessages),
    );

  if (!logChannel) {
    console.warn(`⚠️  Brak kanału do logów na serwerze ${guild.name} — pomijam wysyłkę embeda.`);
    return;
  }

  // ── Buduj embed ──────────────────────────────
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('👋 Nowy członek dołączył!')
    .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
    .addFields(
      {
        name: '👤 Użytkownik',
        value: `${member} (${member.user.tag})`,
        inline: true,
      },
      {
        name: '🆔 ID',
        value: member.id,
        inline: true,
      },
    )
    .setTimestamp()
    .setFooter({ text: `Członków na serwerze: ${guild.memberCount}` });

  if (usedInvite) {
    const inviter = usedInvite.inviter;
    embed.addFields(
      {
        name: '🔗 Zaproszenie',
        value: `\`${usedInvite.code}\``,
        inline: true,
      },
      {
        name: '📨 Zaproszony przez',
        value: inviter ? `${inviter} (${inviter.tag})` : '❓ Nieznany',
        inline: true,
      },
      {
        name: '📊 Łączne użycia tego linku',
        value: `${usedInvite.uses}`,
        inline: true,
      },
    );

    if (usedInvite.maxUses) {
      embed.addFields({
        name: '⏱️ Limit użyć',
        value: `${usedInvite.uses}/${usedInvite.maxUses}`,
        inline: true,
      });
    }
  } else {
    embed.addFields({
      name: '🔗 Zaproszenie',
      value: '❓ Nie udało się ustalić (Vanity URL lub link już usunięty)',
      inline: false,
    });
  }

  try {
    await logChannel.send({ embeds: [embed] });
  } catch (err) {
    console.error(`⚠️  Nie udało się wysłać embeda na kanał ${logChannel.name}:`, err.message);
  }
});

/** Opcjonalnie: log gdy ktoś wychodzi */
client.on('guildMemberRemove', async (member) => {
  const guild = member.guild;

  const logChannel = guild.channels.cache.find(
    (c) =>
      c.isTextBased() &&
      (c.name === 'invite-logs' || c.name === 'logi-zaproszen' || c.name === 'invites'),
  );
  if (!logChannel) return;

  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle('🚪 Użytkownik opuścił serwer')
    .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
    .addFields(
      { name: '👤 Użytkownik', value: `${member.user.tag}`, inline: true },
      { name: '🆔 ID', value: member.id, inline: true },
    )
    .setTimestamp()
    .setFooter({ text: `Członków na serwerze: ${guild.memberCount}` });

  try {
    await logChannel.send({ embeds: [embed] });
  } catch (err) {
    console.error(`⚠️  Nie udało się wysłać embeda (wyjście) na kanał ${logChannel.name}:`, err.message);
  }
});

// ────────────────────────────────────────────
// PROSTY COMMAND: !invites @użytkownik
// ────────────────────────────────────────────
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (!message.guild) return;

  const prefix = '!';
  if (!message.content.startsWith(prefix)) return;

  const [cmd, ...args] = message.content.slice(prefix.length).trim().split(/\s+/);

  // !invites – pokaż statystyki zaproszeń dla serwera
  if (cmd === 'invites') {
    // Sprawdź uprawnienia
    if (!message.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return message.reply('❌ Potrzebujesz uprawnienia **Zarządzaj serwerem**.');
    }

    try {
      const invites = await message.guild.invites.fetch();

      // Grupuj po zapraszającym
      const stats = new Map();
      invites.forEach((inv) => {
        if (!inv.inviter) return;
        const id = inv.inviter.id;
        const prev = stats.get(id) ?? { user: inv.inviter, uses: 0, codes: [] };
        prev.uses += inv.uses;
        prev.codes.push(inv.code);
        stats.set(id, prev);
      });

      if (stats.size === 0) {
        return message.reply('📭 Brak aktywnych zaproszeń na tym serwerze.');
      }

      const sorted = [...stats.values()].sort((a, b) => b.uses - a.uses).slice(0, 10);

      const lines = sorted.map(
        (s, i) => `**${i + 1}.** ${s.user.tag} — **${s.uses}** użyć (kody: ${s.codes.map((c) => `\`${c}\``).join(', ')})`,
      );

      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`📊 Top zapraszający na ${message.guild.name}`)
        .setDescription(lines.join('\n'))
        .setTimestamp();

      return message.reply({ embeds: [embed] });
    } catch (err) {
      console.error(err);
      return message.reply('❌ Błąd podczas pobierania zaproszeń.');
    }
  }
});

// ────────────────────────────────────────────
// STABILNOŚĆ NA RAILWAY — łapanie błędów, żeby proces się nie wywalał po cichu
// ────────────────────────────────────────────
client.on('error', (err) => {
  console.error('❌ Błąd klienta Discord:', err);
});

client.on('shardError', (err) => {
  console.error('❌ Błąd shardu:', err);
});

process.on('unhandledRejection', (err) => {
  console.error('❌ Nieobsłużony reject:', err);
});

process.on('uncaughtException', (err) => {
  console.error('❌ Nieobsłużony wyjątek:', err);
});

if (!process.env.DISCORD_TOKEN) {
  console.error('❌ Brak zmiennej środowiskowej DISCORD_TOKEN — ustaw ją w Railway (Variables) i zrób redeploy.');
  process.exit(1);
}

client.login(process.env.DISCORD_TOKEN).catch((err) => {
  console.error('❌ Nie udało się zalogować bota (sprawdź token i intencje w Discord Developer Portal):', err.message);
  process.exit(1);
});
