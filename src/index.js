require("dotenv").config();
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, ComponentType,
  EmbedBuilder, GatewayIntentBits, PermissionFlagsBits, StringSelectMenuBuilder
} = require("discord.js");
const {
  AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState,
  joinVoiceChannel, VoiceConnectionStatus
} = require("@discordjs/voice");
const { EdgeTTS } = require("node-edge-tts");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates]
});

const prefix = process.env.BOT_PREFIX || "!";
const COLORS = { success: 0x7d8590, error: 0xed4245, info: 0x5865f2 };
const ITEMS_PER_PAGE = 15;
const TTS_VOICE = "es-MX-JorgeNeural";
const voiceReaders = new Map();

function makeEmbed(title, description, color = COLORS.success) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
}

async function lockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { SendMessages: false, AddReactions: false, CreatePublicThreads: false, CreatePrivateThreads: false });
}

async function unlockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { SendMessages: null, AddReactions: null, CreatePublicThreads: null, CreatePrivateThreads: null });
}

async function purgeChannel(channel, amount) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  if (!Number.isInteger(amount) || amount < 1 || amount > 200) throw new Error("La cantidad debe estar entre 1 y 200.");
  const messages = await channel.messages.fetch({ limit: amount });
  const list = [...messages.values()];
  let deleted = 0;
  for (let index = 0; index < list.length; index += 100) deleted += (await channel.bulkDelete(list.slice(index, index + 100), true)).size;
  return deleted;
}

async function stopVoiceReader(guildId) {
  const session = voiceReaders.get(guildId);
  if (!session) return false;
  voiceReaders.delete(guildId);
  clearInterval(session.reconnectTimer);
  session.player.stop(true);
  if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) session.connection.destroy();
  return true;
}

function cleanSpeechText(content) {
  return content
    .replace(/https?:\/\/\S+/gi, " enlace omitido ")
    .replace(/<@!?\d+>/g, " mención ")
    .replace(/<@&\d+>/g, " rol mencionado ")
    .replace(/<#\d+>/g, " canal mencionado ")
    .replace(/@everyone|@here/gi, " mención general ")
    .replace(/<a?:\w+:\d+>/g, " emoji ")
    .replace(/```[\s\S]*?```|`([^`]*)`/g, "$1")
    .replace(/[*_~|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function queueVoiceMessage(message, session) {
  const text = cleanSpeechText(message.content || "");
  if (!text || text.startsWith(prefix) || session.pending >= 8) return;
  session.pending += 1;
  session.queue = session.queue.then(async () => {
    if (voiceReaders.get(message.guild.id) !== session) return;
    const outputPath = path.join(os.tmpdir(), `reader-${crypto.randomUUID()}.mp3`);
    try {
      const tts = new EdgeTTS({ voice: TTS_VOICE, lang: "es-MX", outputFormat: "audio-24khz-48kbitrate-mono-mp3" });
      await tts.ttsPromise(`${message.member?.displayName || message.author.username} dice: ${text}`, outputPath);
      if (voiceReaders.get(message.guild.id) !== session) return;
      await entersState(session.connection, VoiceConnectionStatus.Ready, 60_000);
      const resource = createAudioResource(outputPath);
      session.player.play(resource);
      await entersState(session.player, AudioPlayerStatus.Idle, 90_000);
    } finally {
      await fs.unlink(outputPath).catch(() => {});
    }
  }).catch((error) => console.error("Error leyendo mensaje de voz:", error))
    .finally(() => { session.pending = Math.max(0, session.pending - 1); });
}

function configureVoiceRecovery(guildId, session) {
  session.connection.on("error", (error) => console.error(`[lector:${guildId}] Error de voz:`, error));
  session.connection.on("stateChange", (oldState, newState) => {
    console.log(`[lector:${guildId}] ${oldState.status} -> ${newState.status}`);
  });
  // Mantén la sesión y vuelve a intentar si Discord/Railway corta temporalmente la conexión.
  session.reconnectTimer = setInterval(() => {
    if (voiceReaders.get(guildId) !== session) return;
    const status = session.connection.state.status;
    if (status === VoiceConnectionStatus.Disconnected) {
      console.warn(`[lector:${guildId}] Conexión perdida; reintentando...`);
      session.connection.rejoin();
    }
  }, 8_000);
}

async function startVoiceReader(interaction) {
  const guild = interaction.guild;
  const requestedChannel = interaction.options.getChannel("channel");
  const member = await guild.members.fetch(interaction.user.id);
  const channel = requestedChannel || member.voice.channel;
  if (!channel || channel.type !== ChannelType.GuildVoice) throw new Error("Indica un canal de voz o únete a uno antes de usar /lector.");
  const botMember = await guild.members.fetchMe();
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    throw new Error("Dame los permisos Ver canal, Conectar y Hablar en ese canal de voz.");
  }

  await stopVoiceReader(guild.id);
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: false,
    group: `reader-${guild.id}`
  });
  const player = createAudioPlayer();
  connection.subscribe(player);
  const session = { channelId: channel.id, connection, player, queue: Promise.resolve(), pending: 0, reconnectTimer: null };
  voiceReaders.set(guild.id, session);
  configureVoiceRecovery(guild.id, session);

  // Do not destroy the connection on a slow handshake. Keep the session alive so the
  // reconnect loop can recover it; the user can explicitly stop it with /detenerlector.
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 45_000);
    return { channel, ready: true };
  } catch (error) {
    console.error(`[lector:${guild.id}] Aún no llega a Ready:`, error);
    return { channel, ready: false };
  }
}

function verificationLabel(level) {
  return ["Ninguna", "Baja", "Media", "Alta", "Muy alta"][level] || "Desconocida";
}

function serverOverviewEmbed(guild, owner, channelCount) {
  return new EmbedBuilder().setTitle(`Información de ${guild.name}`).setColor(COLORS.info).setThumbnail(guild.iconURL({ size: 256 }))
    .addFields(
      { name: "Propietario", value: `<@${owner.id}> (${owner.user.tag})`, inline: false },
      { name: "ID", value: guild.id, inline: true },
      { name: "Miembros", value: `${guild.memberCount}`, inline: true },
      { name: "Boosts", value: `${guild.premiumSubscriptionCount ?? 0} (nivel ${guild.premiumTier})`, inline: true },
      { name: "Roles", value: `${guild.roles.cache.filter((role) => role.id !== guild.id).size}`, inline: true },
      { name: "Canales", value: `${channelCount}`, inline: true },
      { name: "Verificación", value: verificationLabel(guild.verificationLevel), inline: true },
      { name: "Seguridad 2FA", value: guild.mfaLevel === 1 ? "Requerida para moderadores" : "No requerida para moderadores", inline: true },
      { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
    )
    .setFooter({ text: "El resumen es público; las listas seleccionadas solo las verá quien las solicite." }).setTimestamp();
}

function listingEmbed(guild, section, items, page) {
  const start = page * ITEMS_PER_PAGE;
  const visible = items.slice(start, start + ITEMS_PER_PAGE);
  const description = section === "roles"
    ? (visible.length ? visible.map((role, i) => `**${start + i + 1}.** ${role} — posición **${role.position}**`).join("\n") : "Este servidor no tiene roles personalizados.")
    : (visible.length ? visible.map((emoji, i) => `**${start + i + 1}.** ${emoji} — :${emoji.name}:${emoji.animated ? " (animado)" : ""}`).join("\n") : "Este servidor no tiene emojis personalizados.");
  const pages = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
  return new EmbedBuilder().setTitle(`${section === "roles" ? "Roles" : "Emojis"} de ${guild.name}`).setDescription(description).setColor(COLORS.info).setFooter({ text: `${items.length} ${section} • Página ${page + 1}/${pages}` });
}

function paginationComponents(section, page, total) {
  const pages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`serverinfo:${section}:prev`).setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`serverinfo:${section}:next`).setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
  )];
}

function selectMenu() {
  return [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("serverinfo:select").setPlaceholder("Selecciona una sección; el resultado solo lo verás tú")
    .addOptions(
      { label: "Servidor", description: "Ver el resumen privado del servidor", value: "server" },
      { label: "Roles", description: "Ver roles por jerarquía, de mayor a menor", value: "roles" },
      { label: "Emojis", description: "Ver emojis personalizados", value: "emojis" }
    ))];
}

client.once("ready", () => console.log(`${client.user.tag} está conectado.`));

client.on("interactionCreate", async (interaction) => {
  if (interaction.isStringSelectMenu() && interaction.customId === "serverinfo:select") {
    try {
      const guild = interaction.guild;
      if (!guild) return interaction.reply({ content: "Este menú solo funciona dentro de un servidor.", ephemeral: true });
      const selection = interaction.values[0];
      await interaction.deferReply({ ephemeral: true });
      if (selection === "server") {
        const [owner, channels] = await Promise.all([guild.fetchOwner(), guild.channels.fetch()]);
        return interaction.editReply({ embeds: [serverOverviewEmbed(guild, owner, channels.size)], components: [] });
      }
      const [roles, emojis] = await Promise.all([guild.roles.fetch(), guild.emojis.fetch()]);
      const roleList = [...roles.values()].filter((role) => role.id !== guild.id).sort((a, b) => b.position - a.position || b.id.localeCompare(a.id));
      const emojiList = [...emojis.values()].sort((a, b) => a.name.localeCompare(b.name));
      const section = selection;
      const items = section === "roles" ? roleList : emojiList;
      const privateMessage = await interaction.editReply({ embeds: [listingEmbed(guild, section, items, 0)], components: paginationComponents(section, 0, items.length) });
      let page = 0;
      const pager = privateMessage.createMessageComponentCollector({ componentType: ComponentType.Button, time: 5 * 60 * 1000 });
      pager.on("collect", async (button) => {
        if (button.user.id !== interaction.user.id) return button.reply({ content: "Este panel privado pertenece a otra persona.", ephemeral: true });
        page = button.customId.endsWith(":prev") ? Math.max(0, page - 1) : Math.min(Math.ceil(items.length / ITEMS_PER_PAGE) - 1, page + 1);
        await button.update({ embeds: [listingEmbed(guild, section, items, page)], components: paginationComponents(section, page, items.length) });
      });
      pager.on("end", async () => interaction.editReply({ components: [] }).catch(() => {}));
    } catch (error) {
      console.error("Error al abrir sección de serverinfo:", error);
      const payload = { content: "No se pudo cargar esa sección.", embeds: [], components: [] };
      if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
      else await interaction.reply({ ...payload, ephemeral: true }).catch(() => {});
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === "lector") {
      await interaction.deferReply({ ephemeral: true });
      const result = await startVoiceReader(interaction);
      const text = result.ready
        ? `Me conecté a ${result.channel} y leeré los mensajes nuevos de su chat de voz con voz masculina en español. Usa /detenerlector para salir.`
        : `Sigo intentando conectar con ${result.channel}. Mantendré el lector activo y reintentaré automáticamente; usa /detenerlector para cancelar.`;
      return interaction.editReply({ embeds: [makeEmbed(result.ready ? "Lector conectado" : "Conexión en curso", text)] });
    }

    if (interaction.commandName === "detenerlector") {
      const stopped = await stopVoiceReader(interaction.guildId);
      return interaction.reply({ embeds: [makeEmbed(stopped ? "Lector detenido" : "Lector inactivo", stopped ? "Salí del canal de voz." : "No había un lector activo.")], ephemeral: true });
    }

    if (interaction.commandName === "ban" || interaction.commandName === "kick") {
      const isBan = interaction.commandName === "ban";
      const permission = isBan ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers;
      if (!interaction.memberPermissions?.has(permission)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", `Necesitas permiso para ${isBan ? "banear" : "expulsar"} miembros.`, COLORS.error)], ephemeral: true });
      const target = interaction.options.getUser("usuario", true);
      const reason = interaction.options.getString("razon") || `${isBan ? "Baneado" : "Expulsado"} por ${interaction.user.tag}`;
      await interaction.deferReply();
      const member = await interaction.guild.members.fetch(target.id).catch(() => null);
      if (isBan) await interaction.guild.members.ban(target.id, { reason });
      else {
        if (!member) throw new Error("El usuario no es miembro de este servidor.");
        await member.kick(reason);
      }
      return interaction.editReply({ embeds: [makeEmbed(isBan ? "Usuario baneado" : "Usuario expulsado", `${interaction.user} ha ${isBan ? "baneado" : "expulsado"} a ${target}.`)] });
    }

    if (interaction.commandName === "lock" || interaction.commandName === "unlock") {
      const isLock = interaction.commandName === "lock";
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar canales.", COLORS.error)], ephemeral: true });
      await interaction.deferReply();
      const channel = interaction.options.getChannel("channel") || interaction.channel;
      if (isLock) {
        await lockChannel(channel);
        return interaction.editReply({ embeds: [makeEmbed("Canal bloqueado", `🔒 Se bloqueó ${channel}.`)] });
      }
      await unlockChannel(channel);
      return interaction.editReply({ embeds: [makeEmbed("Canal desbloqueado", `🔓 Se desbloqueó ${channel}.`)] });
    }

    if (interaction.commandName === "purge") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar mensajes.", COLORS.error)], ephemeral: true });
      await interaction.deferReply({ ephemeral: true });
      const deleted = await purgeChannel(interaction.channel, interaction.options.getInteger("amount", true));
      return interaction.editReply({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes en ${interaction.channel}.`)] });
    }

    if (interaction.commandName === "serverinfo") {
      await interaction.deferReply();
      const [owner, channels] = await Promise.all([interaction.guild.fetchOwner(), interaction.guild.channels.fetch()]);
      return interaction.editReply({ embeds: [serverOverviewEmbed(interaction.guild, owner, channels.size)], components: selectMenu() });
    }
  } catch (error) {
    console.error("Error al ejecutar comando slash:", error);
    const embed = makeEmbed("No se pudo completar el comando", error.message || "Ocurrió un error inesperado.", COLORS.error);
    if (interaction.deferred || interaction.replied) await interaction.editReply({ embeds: [embed], components: [] }).catch(() => {});
    else await interaction.reply({ embeds: [embed], ephemeral: true }).catch(() => {});
  }
});

client.on("messageCreate", async (message) => {
  if (message.author.bot || !message.guild) return;
  const activeReader = voiceReaders.get(message.guild.id);
  if (activeReader && message.channelId === activeReader.channelId) queueVoiceMessage(message, activeReader);

  const [rawCommand, ...args] = message.content.trim().split(/\s+/);
  if (!rawCommand?.toLowerCase().startsWith(prefix)) return;
  const command = rawCommand.slice(prefix.length).toLowerCase();
  try {
    if (command === "ban" || command === "kick") {
      const isBan = command === "ban";
      const permission = isBan ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers;
      if (!message.member.permissions.has(permission)) return message.reply({ embeds: [makeEmbed("Permiso denegado", `Necesitas permiso para ${isBan ? "banear" : "expulsar"} miembros.`, COLORS.error)] });
      if (!message.reference?.messageId) return message.reply({ embeds: [makeEmbed("Responde a un mensaje", `Usa ${prefix}${command} respondiendo al mensaje del usuario que quieres ${isBan ? "banear" : "expulsar"}.`, COLORS.error)] });
      const referenced = await message.fetchReference();
      const target = referenced.author;
      if (target.id === message.author.id || target.id === client.user.id) return message.reply({ embeds: [makeEmbed("Acción no permitida", "No puedes aplicar esta acción a ese usuario.", COLORS.error)] });
      const reason = args.join(" ").trim() || `${isBan ? "Baneado" : "Expulsado"} por ${message.author.tag}`;
      const member = await message.guild.members.fetch(target.id).catch(() => null);
      if (isBan) await message.guild.members.ban(target.id, { reason });
      else {
        if (!member) return message.reply({ embeds: [makeEmbed("No es miembro", "El usuario ya no está en este servidor.", COLORS.error)] });
        await member.kick(reason);
      }
      return message.reply({ embeds: [makeEmbed(isBan ? "Usuario baneado" : "Usuario expulsado", `${message.author} ha ${isBan ? "baneado" : "expulsado"} a <@${target.id}>.`)] });
    }
    if (command === "lock" || command === "unlock") {
      const isLock = command === "lock";
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar canales.", COLORS.error)] });
      const channel = message.mentions.channels.first() || message.channel;
      if (isLock) {
        await lockChannel(channel);
        return message.reply({ embeds: [makeEmbed("Canal bloqueado", `🔒 Se bloqueó ${channel}.`)] });
      }
      await unlockChannel(channel);
      return message.reply({ embeds: [makeEmbed("Canal desbloqueado", `🔓 Se desbloqueó ${channel}.`)] });
    }
    if (command === "purge") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar mensajes.", COLORS.error)] });
      if (!args[0] || !/^\d+$/.test(args[0])) return message.reply({ embeds: [makeEmbed("Cantidad requerida", `Usa \`${prefix}purge <cantidad>\` con un número entre 1 y 200.`, COLORS.error)] });
      const amount = Number(args[0]);
      if (amount < 1 || amount > 200) return message.reply({ embeds: [makeEmbed("Cantidad no válida", "La cantidad debe estar entre 1 y 200.", COLORS.error)] });
      const deleted = await purgeChannel(message.channel, amount);
      return message.channel.send({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes en ${message.channel}.`)] });
    }
    if (command === "serverinfo") {
      const [owner, channels] = await Promise.all([message.guild.fetchOwner(), message.guild.channels.fetch()]);
      return message.reply({ embeds: [serverOverviewEmbed(message.guild, owner, channels.size)] });
    }
  } catch (error) {
    console.error("Error al ejecutar comando con prefijo:", error);
    await message.reply({ embeds: [makeEmbed("No se pudo completar el comando", error.message || "Ocurrió un error inesperado.", COLORS.error)] }).catch(() => {});
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error("Falta configurar DISCORD_TOKEN.");
  process.exit(1);
}
client.login(process.env.DISCORD_TOKEN);
