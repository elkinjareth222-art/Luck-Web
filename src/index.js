require("dotenv").config();
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

// Ensure @discordjs/voice can find a bundled FFmpeg binary to decode Edge TTS MP3.
try {
  const ffmpegPath = require("ffmpeg-static");
  if (ffmpegPath) process.env.FFMPEG_PATH = ffmpegPath;
} catch (error) {
  console.error("ffmpeg-static is unavailable; audio playback may fail:", error.message);
}

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, ComponentType,
  EmbedBuilder, GatewayIntentBits, PermissionFlagsBits, StringSelectMenuBuilder
} = require("discord.js");
const {
  AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState,
  joinVoiceChannel, StreamType, VoiceConnectionStatus
} = require("@discordjs/voice");
const { EdgeTTS } = require("node-edge-tts");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates]
});
const prefix = process.env.BOT_PREFIX || "!";
const COLORS = { success: 0x7d8590, error: 0xed4245, info: 0x5865f2 };
const ITEMS_PER_PAGE = 15;
const voiceReaders = new Map();

function makeEmbed(title, description, color = COLORS.success) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
}

async function lockChannel(channel, locked) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: locked ? false : null, AddReactions: locked ? false : null,
    CreatePublicThreads: locked ? false : null, CreatePrivateThreads: locked ? false : null
  });
}

async function purgeChannel(channel, amount) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  if (!Number.isInteger(amount) || amount < 1 || amount > 200) throw new Error("La cantidad debe estar entre 1 y 200.");
  const messages = [...(await channel.messages.fetch({ limit: amount })).values()];
  let deleted = 0;
  for (let i = 0; i < messages.length; i += 100) deleted += (await channel.bulkDelete(messages.slice(i, i + 100), true)).size;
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
  return content.replace(/https?:\/\/\S+/gi, " enlace omitido ")
    .replace(/<@!?\d+>/g, " mención ").replace(/<@&\d+>/g, " rol mencionado ")
    .replace(/<#\d+>/g, " canal mencionado ").replace(/@everyone|@here/gi, " mención general ")
    .replace(/<a?:\w+:\d+>/g, " emoji ").replace(/```[\s\S]*?```|`([^`]*)`/g, "$1")
    .replace(/[*_~|]/g, "").replace(/\s+/g, " ").trim().slice(0, 350);
}

function queueVoiceMessage(message, session) {
  const text = cleanSpeechText(message.content || "");
  if (!text || text.startsWith(prefix) || session.pending >= 8) return;
  session.pending += 1;
  session.queue = session.queue.then(async () => {
    if (voiceReaders.get(message.guild.id) !== session) return;
    const audioPath = path.join(os.tmpdir(), `reader-${crypto.randomUUID()}.mp3`);
    try {
      const tts = new EdgeTTS({ voice: "es-MX-JorgeNeural", lang: "es-MX", outputFormat: "audio-24khz-48kbitrate-mono-mp3" });
      await tts.ttsPromise(`${message.member?.displayName || message.author.username} dice: ${text}`, audioPath);
      if (voiceReaders.get(message.guild.id) !== session) return;
      await entersState(session.connection, VoiceConnectionStatus.Ready, 45_000);
      const resource = createAudioResource(audioPath, { inputType: StreamType.Arbitrary });
      session.player.play(resource);
      await entersState(session.player, AudioPlayerStatus.Playing, 20_000);
      await entersState(session.player, AudioPlayerStatus.Idle, 120_000);
      console.log(`[lector:${message.guild.id}] Mensaje leído de ${message.author.tag}`);
    } catch (error) {
      console.error(`[lector:${message.guild.id}] Falló TTS/reproducción:`, error);
    } finally {
      await fs.unlink(audioPath).catch(() => {});
    }
  }).catch((error) => console.error(`[lector:${message.guild.id}] Error en la cola:`, error))
    .finally(() => { session.pending = Math.max(0, session.pending - 1); });
}

function createReaderSession(guild, channel, queue = Promise.resolve(), pending = 0) {
  const connection = joinVoiceChannel({
    channelId: channel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true, selfMute: false, group: `reader-${guild.id}`
  });
  const player = createAudioPlayer();
  connection.subscribe(player);
  const session = { channelId: channel.id, connection, player, queue, pending, reconnectTimer: null, reconnecting: false };
  voiceReaders.set(guild.id, session);

  connection.on("error", (error) => console.error(`[lector:${guild.id}] Error de conexión:`, error));
  connection.on("stateChange", (oldState, newState) => {
    console.log(`[lector:${guild.id}] Voz: ${oldState.status} -> ${newState.status}`);
  });
  player.on("error", (error) => console.error(`[lector:${guild.id}] Error del reproductor:`, error));

  session.reconnectTimer = setInterval(() => {
    if (voiceReaders.get(guild.id) !== session || session.reconnecting) return;
    const status = connection.state.status;
    if (status === VoiceConnectionStatus.Disconnected) {
      session.reconnecting = true;
      connection.rejoin({ channelId: channel.id });
      setTimeout(() => { session.reconnecting = false; }, 5_000).unref?.();
    } else if (status === VoiceConnectionStatus.Destroyed) {
      clearInterval(session.reconnectTimer);
      createReaderSession(guild, channel, session.queue, session.pending);
    }
  }, 5_000);
  session.reconnectTimer.unref?.();
  return session;
}

async function startVoiceReader(interaction) {
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  const channel = interaction.options.getChannel("channel") || member.voice.channel;
  if (!channel || channel.type !== ChannelType.GuildVoice) throw new Error("Indica un canal de voz normal o únete a uno antes de usar /lector.");
  const botMember = await guild.members.fetchMe();
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    throw new Error("Dame Ver canal, Conectar y Hablar en el canal de voz.");
  }
  await stopVoiceReader(guild.id);
  const session = createReaderSession(guild, channel);
  try {
    await entersState(session.connection, VoiceConnectionStatus.Ready, 30_000);
  } catch (error) {
    console.error(`[lector:${guild.id}] Handshake de voz no completado:`, error);
    throw new Error("Discord no completó la conexión de voz. Confirma los permisos y que el servicio de alojamiento permita tráfico UDP de salida.");
  }
  return { channel, session };
}

function serverInfoEmbed(guild, owner, channelCount) {
  const verification = ["Ninguna", "Baja", "Media", "Alta", "Muy alta"][guild.verificationLevel] || "Desconocida";
  return new EmbedBuilder().setTitle(`Información de ${guild.name}`).setColor(COLORS.info).setThumbnail(guild.iconURL({ size: 256 }))
    .addFields(
      { name: "Propietario", value: `<@${owner.id}> (${owner.user.tag})`, inline: false },
      { name: "ID", value: guild.id, inline: true }, { name: "Miembros", value: `${guild.memberCount}`, inline: true },
      { name: "Boosts", value: `${guild.premiumSubscriptionCount ?? 0} (nivel ${guild.premiumTier})`, inline: true },
      { name: "Roles", value: `${guild.roles.cache.filter((r) => r.id !== guild.id).size}`, inline: true },
      { name: "Canales", value: `${channelCount}`, inline: true }, { name: "Verificación", value: verification, inline: true },
      { name: "Seguridad 2FA", value: guild.mfaLevel ? "Requerida para moderadores" : "No requerida para moderadores", inline: true },
      { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
    ).setTimestamp();
}

function sectionMenu() {
  return [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("serverinfo:select").setPlaceholder("Selecciona una sección; el resultado solo lo verás tú")
    .addOptions({ label: "Servidor", value: "server" }, { label: "Roles", value: "roles" }, { label: "Emojis", value: "emojis" }))];
}

function listEmbed(guild, type, items, page) {
  const start = page * ITEMS_PER_PAGE;
  const visible = items.slice(start, start + ITEMS_PER_PAGE);
  const rows = type === "roles"
    ? visible.map((r, i) => `**${start + i + 1}.** ${r} — posición ${r.position}`)
    : visible.map((e, i) => `**${start + i + 1}.** ${e} — :${e.name}:${e.animated ? " (animado)" : ""}`);
  const pages = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
  return new EmbedBuilder().setColor(COLORS.info).setTitle(`${type === "roles" ? "Roles" : "Emojis"} de ${guild.name}`)
    .setDescription(rows.join("\n") || `No hay ${type} personalizados.`).setFooter({ text: `${items.length} ${type} • Página ${page + 1}/${pages}` });
}

function pagerRow(type, page, total) {
  const pages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`serverinfo:${type}:prev`).setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`serverinfo:${type}:next`).setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
  )];
}

async function runCookieGame(interaction) {
  const embed = new EmbedBuilder().setColor(COLORS.info).setDescription("Click the cookie in **[ 5 ]**");
  await interaction.reply({ embeds: [embed] });
  const gameMessage = await interaction.fetchReply();
  for (let count = 4; count >= 0; count--) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    embed.setDescription(`Click the cookie in **[ ${count} ]**`);
    await gameMessage.edit({ embeds: [embed] }).catch(() => {});
  }
  const button = new ButtonBuilder().setCustomId(`cookiegame:${gameMessage.id}`).setEmoji("🍪").setStyle(ButtonStyle.Primary);
  embed.setDescription("Click the cookie!");
  await gameMessage.edit({ embeds: [embed], components: [new ActionRowBuilder().addComponents(button)] });
  const collector = gameMessage.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60_000, max: 1 });
  collector.on("collect", async (click) => {
    embed.setDescription(`<@${click.user.id}> clicked the cookie first! 🍪`);
    await click.update({ embeds: [embed], components: [new ActionRowBuilder().addComponents(ButtonBuilder.from(button).setDisabled(true))] });
  });
  collector.on("end", async (collected) => {
    if (collected.size) return;
    embed.setDescription("Nobody clicked the cookie in time. 🍪");
    await gameMessage.edit({ embeds: [embed], components: [new ActionRowBuilder().addComponents(ButtonBuilder.from(button).setDisabled(true))] }).catch(() => {});
  });
}

client.once("ready", () => console.log(`${client.user.tag} está conectado.`));

client.on("interactionCreate", async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith("serverinfo:")) {
    return interaction.reply({ content: "Usa el selector de /serverinfo para abrir una lista privada.", ephemeral: true });
  }
  if (interaction.isStringSelectMenu() && interaction.customId === "serverinfo:select") {
    try {
      await interaction.deferReply({ ephemeral: true });
      const guild = interaction.guild;
      const type = interaction.values[0];
      if (type === "server") {
        const [owner, channels] = await Promise.all([guild.fetchOwner(), guild.channels.fetch()]);
        return interaction.editReply({ embeds: [serverInfoEmbed(guild, owner, channels.size)], components: [] });
      }
      const [roles, emojis] = await Promise.all([guild.roles.fetch(), guild.emojis.fetch()]);
      const items = type === "roles" ? [...roles.values()].filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position) : [...emojis.values()].sort((a, b) => a.name.localeCompare(b.name));
      const msg = await interaction.editReply({ embeds: [listEmbed(guild, type, items, 0)], components: pagerRow(type, 0, items.length) });
      let page = 0;
      const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button, time: 300_000 });
      collector.on("collect", async (click) => {
        if (click.user.id !== interaction.user.id) return click.reply({ content: "Este panel privado pertenece a otra persona.", ephemeral: true });
        page = click.customId.endsWith(":prev") ? Math.max(0, page - 1) : Math.min(Math.ceil(items.length / ITEMS_PER_PAGE) - 1, page + 1);
        await click.update({ embeds: [listEmbed(guild, type, items, page)], components: pagerRow(type, page, items.length) });
      });
      collector.on("end", () => interaction.editReply({ components: [] }).catch(() => {}));
    } catch (error) {
      console.error("serverinfo error:", error);
      if (interaction.deferred) await interaction.editReply({ content: "No se pudo cargar la sección.", embeds: [], components: [] }).catch(() => {});
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === "cookiegame") return runCookieGame(interaction);
    if (interaction.commandName === "lector") {
      await interaction.deferReply({ ephemeral: true });
      const { channel } = await startVoiceReader(interaction);
      return interaction.editReply({ embeds: [makeEmbed("Lector conectado", `Estoy conectado a ${channel}. Lee mensajes nuevos escritos en el chat de ese canal con voz en español. Usa /detenerlector para salir.`)] });
    }
    if (interaction.commandName === "detenerlector") {
      const stopped = await stopVoiceReader(interaction.guildId);
      return interaction.reply({ embeds: [makeEmbed(stopped ? "Lector detenido" : "Lector inactivo", stopped ? "Salí del canal de voz." : "No había un lector activo.")], ephemeral: true });
    }
    if (interaction.commandName === "ban" || interaction.commandName === "kick") {
      const ban = interaction.commandName === "ban";
      const permission = ban ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers;
      if (!interaction.memberPermissions?.has(permission)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes el permiso requerido.", COLORS.error)], ephemeral: true });
      const target = interaction.options.getUser("usuario", true);
      const reason = interaction.options.getString("razon") || `Acción por ${interaction.user.tag}`;
      await interaction.deferReply();
      const member = await interaction.guild.members.fetch(target.id).catch(() => null);
      if (ban) await interaction.guild.members.ban(target.id, { reason });
      else if (member) await member.kick(reason);
      else throw new Error("El usuario no es miembro de este servidor.");
      return interaction.editReply({ embeds: [makeEmbed(ban ? "Usuario baneado" : "Usuario expulsado", `${interaction.user} ha ${ban ? "baneado" : "expulsado"} a ${target}.`)] });
    }
    if (interaction.commandName === "lock" || interaction.commandName === "unlock") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar canales.", COLORS.error)], ephemeral: true });
      await interaction.deferReply();
      const channel = interaction.options.getChannel("channel") || interaction.channel;
      await lockChannel(channel, interaction.commandName === "lock");
      return interaction.editReply({ embeds: [makeEmbed("Listo", `${interaction.commandName === "lock" ? "🔒 Bloqueado" : "🔓 Desbloqueado"} ${channel}.`)] });
    }
    if (interaction.commandName === "purge") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar mensajes.", COLORS.error)], ephemeral: true });
      await interaction.deferReply({ ephemeral: true });
      const count = await purgeChannel(interaction.channel, interaction.options.getInteger("amount", true));
      return interaction.editReply({ embeds: [makeEmbed("Limpieza completada", `Se eliminaron ${count} mensajes.`)] });
    }
    if (interaction.commandName === "serverinfo") {
      await interaction.deferReply();
      const [owner, channels] = await Promise.all([interaction.guild.fetchOwner(), interaction.guild.channels.fetch()]);
      return interaction.editReply({ embeds: [serverInfoEmbed(interaction.guild, owner, channels.size)], components: sectionMenu() });
    }
  } catch (error) {
    console.error("Command error:", error);
    const payload = { embeds: [makeEmbed("No se pudo completar el comando", error.message || "Error inesperado.", COLORS.error)] };
    if (interaction.deferred || interaction.replied) await interaction.editReply({ ...payload, components: [] }).catch(() => {});
    else await interaction.reply({ ...payload, ephemeral: true }).catch(() => {});
  }
});

client.on("messageCreate", async (message) => {
  if (!message.guild) return;
  const reader = voiceReaders.get(message.guild.id);
  // Only process human messages from the exact voice channel selected for the reader.
  if (!message.author.bot && reader && message.channelId === reader.channelId) queueVoiceMessage(message, reader);
  if (message.author.bot) return;
  const [raw, ...args] = message.content.trim().split(/\s+/);
  if (!raw?.toLowerCase().startsWith(prefix)) return;
  const command = raw.slice(prefix.length).toLowerCase();
  try {
    if (command === "ban" || command === "kick") {
      const ban = command === "ban";
      if (!message.member.permissions.has(ban ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes el permiso requerido.", COLORS.error)] });
      if (!message.reference?.messageId) return message.reply({ embeds: [makeEmbed("Responde a un mensaje", `Responde al usuario con ${prefix}${command}.`, COLORS.error)] });
      const target = (await message.fetchReference()).author;
      const member = await message.guild.members.fetch(target.id).catch(() => null);
      if (ban) await message.guild.members.ban(target.id, { reason: args.join(" ") || `Por ${message.author.tag}` });
      else if (member) await member.kick(args.join(" ") || `Por ${message.author.tag}`);
      else return message.reply({ embeds: [makeEmbed("Error", "El usuario ya no está en el servidor.", COLORS.error)] });
      return message.reply({ embeds: [makeEmbed(ban ? "Usuario baneado" : "Usuario expulsado", `${message.author} ha ${ban ? "baneado" : "expulsado"} a <@${target.id}>.`)] });
    }
    if (command === "lock" || command === "unlock") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar canales.", COLORS.error)] });
      const channel = message.mentions.channels.first() || message.channel;
      await lockChannel(channel, command === "lock");
      return message.reply({ embeds: [makeEmbed("Listo", `${command === "lock" ? "🔒 Bloqueado" : "🔓 Desbloqueado"} ${channel}.`)] });
    }
    if (command === "purge") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas Gestionar mensajes.", COLORS.error)] });
      const count = Number(args[0]);
      if (!/^\d+$/.test(args[0] || "") || count < 1 || count > 200) return message.reply({ embeds: [makeEmbed("Cantidad requerida", `Usa ${prefix}purge <cantidad> (1-200).`, COLORS.error)] });
      const deleted = await purgeChannel(message.channel, count);
      return message.channel.send({ embeds: [makeEmbed("Limpieza completada", `Se eliminaron ${deleted} mensajes.`)] });
    }
  } catch (error) {
    console.error("Prefix command error:", error);
    await message.reply({ embeds: [makeEmbed("No se pudo completar el comando", error.message || "Error inesperado.", COLORS.error)] }).catch(() => {});
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error("Falta configurar DISCORD_TOKEN.");
  process.exit(1);
}
client.login(process.env.DISCORD_TOKEN);
