require("dotenv").config();

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  ComponentType,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
  StringSelectMenuBuilder
} = require("discord.js");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
});

const prefix = process.env.BOT_PREFIX || "!";
const COLORS = { success: 0x7d8590, error: 0xed4245, info: 0x5865f2 };
const ITEMS_PER_PAGE = 15;

function makeEmbed(title, description, color = COLORS.success) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
}

async function lockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: false, AddReactions: false, CreatePublicThreads: false, CreatePrivateThreads: false
  });
}

async function unlockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: null, AddReactions: null, CreatePublicThreads: null, CreatePrivateThreads: null
  });
}

async function purgeChannel(channel, amount) {
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El comando solo funciona en canales de texto.");
  if (!Number.isInteger(amount) || amount < 1 || amount > 200) throw new Error("La cantidad debe estar entre 1 y 200.");
  const messages = await channel.messages.fetch({ limit: amount });
  const list = [...messages.values()];
  let deleted = 0;
  for (let index = 0; index < list.length; index += 100) {
    deleted += (await channel.bulkDelete(list.slice(index, index + 100), true)).size;
  }
  return deleted;
}

function verificationLabel(level) {
  return ["Ninguna", "Baja", "Media", "Alta", "Muy alta"][level] || "Desconocida";
}

function serverOverviewEmbed(guild, owner, channelCount) {
  return new EmbedBuilder()
    .setTitle(`Información de ${guild.name}`)
    .setColor(COLORS.info)
    .setThumbnail(guild.iconURL({ size: 256 }))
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
    .setFooter({ text: "El resumen es público; las listas seleccionadas solo las verá quien las solicite." })
    .setTimestamp();
}

function listingEmbed(guild, section, items, page) {
  const start = page * ITEMS_PER_PAGE;
  const visible = items.slice(start, start + ITEMS_PER_PAGE);
  let description;
  if (section === "roles") {
    description = visible.length
      ? visible.map((role, i) => `**${start + i + 1}.** ${role} — posición **${role.position}**`).join("\n")
      : "Este servidor no tiene roles personalizados.";
  } else {
    description = visible.length
      ? visible.map((emoji, i) => `**${start + i + 1}.** ${emoji} — :${emoji.name}:${emoji.animated ? " (animado)" : ""}`).join("\n")
      : "Este servidor no tiene emojis personalizados.";
  }
  const pages = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
  return new EmbedBuilder().setTitle(`${section === "roles" ? "Roles" : "Emojis"} de ${guild.name}`)
    .setDescription(description).setColor(COLORS.info)
    .setFooter({ text: `${items.length} ${section} • Página ${page + 1}/${pages}` });
}

function paginationComponents(section, page, total) {
  const pages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`serverinfo:${section}:prev`).setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`serverinfo:${section}:next`).setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
  )];
}

function selectMenu() {
  return [new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId("serverinfo:select")
      .setPlaceholder("Selecciona una sección; el resultado solo lo verás tú")
      .addOptions(
        { label: "Servidor", description: "Ver el resumen privado del servidor", value: "server" },
        { label: "Roles", description: "Ver roles por jerarquía, de mayor a menor", value: "roles" },
        { label: "Emojis", description: "Ver emojis personalizados", value: "emojis" }
      )
  )];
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
      const roleList = [...roles.values()].filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position || b.id.localeCompare(a.id));
      const emojiList = [...emojis.values()].sort((a, b) => a.name.localeCompare(b.name));
      const section = selection;
      const items = section === "roles" ? roleList : emojiList;
      const privateMessage = await interaction.editReply({
        embeds: [listingEmbed(guild, section, items, 0)],
        components: paginationComponents(section, 0, items.length)
      });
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
    if (interaction.commandName === "ban" || interaction.commandName === "kick") {
      const isBan = interaction.commandName === "ban";
      const permission = isBan ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers;
      if (!interaction.memberPermissions?.has(permission)) {
        return interaction.reply({ embeds: [makeEmbed("Permiso denegado", `Necesitas permiso para ${isBan ? "banear" : "expulsar"} miembros.`, COLORS.error)], ephemeral: true });
      }
      const target = interaction.options.getUser("usuario", true);
      const reason = interaction.options.getString("razon") || `${isBan ? "Baneado" : "Expulsado"} por ${interaction.user.tag}`;
      await interaction.deferReply();
      const member = await interaction.guild.members.fetch(target.id).catch(() => null);
      if (isBan) {
        await interaction.guild.members.ban(target.id, { reason });
      } else {
        if (!member) throw new Error("El usuario no es miembro de este servidor.");
        await member.kick(reason);
      }
      return interaction.editReply({ embeds: [makeEmbed(isBan ? "Usuario baneado" : "Usuario expulsado", `${interaction.user} ha ${isBan ? "baneado" : "expulsado"} a ${target}.`)] });
    }

    if (interaction.commandName === "lock" || interaction.commandName === "unlock") {
      const isLock = interaction.commandName === "lock";
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar canales.", COLORS.error)], ephemeral: true });
      }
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
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar mensajes.", COLORS.error)], ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const deleted = await purgeChannel(interaction.channel, interaction.options.getInteger("amount", true));
      return interaction.editReply({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes en ${interaction.channel}.`)] });
    }

    if (interaction.commandName === "serverinfo") {
      await interaction.deferReply();
      const guild = interaction.guild;
      const [owner, channels] = await Promise.all([guild.fetchOwner(), guild.channels.fetch()]);
      return interaction.editReply({ embeds: [serverOverviewEmbed(guild, owner, channels.size)], components: selectMenu() });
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
  const [rawCommand, ...args] = message.content.trim().split(/\s+/);
  if (!rawCommand?.toLowerCase().startsWith(prefix)) return;
  const command = rawCommand.slice(prefix.length).toLowerCase();
  try {
    if (command === "ban" || command === "kick") {
      const isBan = command === "ban";
      const permission = isBan ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers;
      if (!message.member.permissions.has(permission)) {
        return message.reply({ embeds: [makeEmbed("Permiso denegado", `Necesitas permiso para ${isBan ? "banear" : "expulsar"} miembros.`, COLORS.error)] });
      }
      if (!message.reference?.messageId) {
        return message.reply({ embeds: [makeEmbed("Responde a un mensaje", `Usa ${prefix}${command} respondiendo al mensaje del usuario que quieres ${isBan ? "banear" : "expulsar"}.`, COLORS.error)] });
      }
      const referenced = await message.fetchReference();
      const target = referenced.author;
      if (target.id === message.author.id || target.id === client.user.id) {
        return message.reply({ embeds: [makeEmbed("Acción no permitida", "No puedes aplicar esta acción a ese usuario.", COLORS.error)] });
      }
      const reason = args.join(" ").trim() || `${isBan ? "Baneado" : "Expulsado"} por ${message.author.tag}`;
      const member = await message.guild.members.fetch(target.id).catch(() => null);
      if (isBan) {
        await message.guild.members.ban(target.id, { reason });
      } else {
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
