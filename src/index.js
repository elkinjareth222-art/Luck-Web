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
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

const prefix = process.env.BOT_PREFIX || "!";
const COLORS = { success: 0x7d8590, error: 0xed4245, info: 0x5865f2 };
const ITEMS_PER_PAGE = 15;

function makeEmbed(title, description, color = COLORS.success) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
}

async function lockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) {
    throw new Error("El comando solo funciona en canales de texto.");
  }
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: false,
    AddReactions: false,
    CreatePublicThreads: false,
    CreatePrivateThreads: false
  });
}

async function unlockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) {
    throw new Error("El comando solo funciona en canales de texto.");
  }
  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: null,
    AddReactions: null,
    CreatePublicThreads: null,
    CreatePrivateThreads: null
  });
}

async function purgeChannel(channel, amount) {
  if (!channel || channel.type !== ChannelType.GuildText) {
    throw new Error("El comando solo funciona en canales de texto.");
  }
  if (!Number.isInteger(amount) || amount < 1 || amount > 200) {
    throw new Error("La cantidad debe estar entre 1 y 200.");
  }

  const messages = await channel.messages.fetch({ limit: amount });
  const messageList = [...messages.values()];
  let deleted = 0;
  for (let index = 0; index < messageList.length; index += 100) {
    const result = await channel.bulkDelete(messageList.slice(index, index + 100), true);
    deleted += result.size;
  }
  return deleted;
}

function verificationLabel(level) {
  const labels = ["Ninguna", "Baja", "Media", "Alta", "Muy alta"];
  return labels[level] || "Desconocida";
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
      { name: "Seguridad 2FA", value: guild.mfaLevel === 1 ? "Activada para moderadores" : "No requerida para moderadores", inline: true },
      { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
    )
    .setTimestamp();
}

function rolesEmbed(guild, roles, page) {
  const pages = Math.max(1, Math.ceil(roles.length / ITEMS_PER_PAGE));
  const start = page * ITEMS_PER_PAGE;
  const visible = roles.slice(start, start + ITEMS_PER_PAGE);
  const description = visible.length
    ? visible.map((role, index) => `**${start + index + 1}.** ${role} — posición **${role.position}**`).join("\n")
    : "Este servidor todavía no tiene roles personalizados.";

  return new EmbedBuilder()
    .setTitle(`Roles de ${guild.name}`)
    .setDescription(description)
    .setColor(COLORS.info)
    .setFooter({ text: `Ordenados por jerarquía (mayor a menor) • ${roles.length} roles • Página ${page + 1}/${pages}` });
}

function emojisEmbed(guild, emojis, page) {
  const pages = Math.max(1, Math.ceil(emojis.length / ITEMS_PER_PAGE));
  const start = page * ITEMS_PER_PAGE;
  const visible = emojis.slice(start, start + ITEMS_PER_PAGE);
  const description = visible.length
    ? visible.map((emoji, index) => `**${start + index + 1}.** ${emoji}  \`:${emoji.name}:\`${emoji.animated ? " • Animado" : ""}`).join("\n")
    : "Este servidor no tiene emojis personalizados.";

  return new EmbedBuilder()
    .setTitle(`Emojis de ${guild.name}`)
    .setDescription(description)
    .setColor(COLORS.info)
    .setFooter({ text: `${emojis.length} emojis • Página ${page + 1}/${pages}` });
}

function serverInfoComponents(section, page, totalItems) {
  const pages = Math.max(1, Math.ceil(totalItems / ITEMS_PER_PAGE));
  const menu = new StringSelectMenuBuilder()
    .setCustomId("serverinfo:section")
    .setPlaceholder("Selecciona una sección")
    .addOptions(
      { label: "Servidor", description: "Resumen, propietario y seguridad", value: "server", default: section === "server" },
      { label: "Roles", description: "Roles ordenados por jerarquía", value: "roles", default: section === "roles" },
      { label: "Emojis", description: "Emojis personalizados del servidor", value: "emojis", default: section === "emojis" }
    );
  const selectRow = new ActionRowBuilder().addComponents(menu);
  const paginationRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("serverinfo:previous").setLabel("‹").setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId("serverinfo:next").setLabel("›").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
  );
  return [selectRow, paginationRow];
}

client.once("ready", () => console.log(`${client.user.tag} está conectado.`));

client.on("interactionCreate", async (interaction) => {
  if (interaction.isStringSelectMenu() || interaction.isButton()) {
    if (!interaction.customId.startsWith("serverinfo:")) return;
    if (interaction.user.id !== interaction.message.interaction?.user?.id) {
      return interaction.reply({ content: "Este menú solo lo puede usar quien ejecutó /serverinfo.", ephemeral: true });
    }
    // La interacción es atendida por el collector asociado al mensaje.
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  try {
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
      const amount = interaction.options.getInteger("amount", true);
      const deleted = await purgeChannel(interaction.channel, amount);
      return interaction.editReply({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes en ${interaction.channel}.`)] });
    }

    if (interaction.commandName === "serverinfo") {
      await interaction.deferReply({ ephemeral: true });
      const guild = interaction.guild;
      const [owner, roles, emojis, channels] = await Promise.all([
        guild.fetchOwner(),
        guild.roles.fetch(),
        guild.emojis.fetch(),
        guild.channels.fetch()
      ]);
      const roleList = [...roles.values()]
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position || b.id.localeCompare(a.id));
      const emojiList = [...emojis.values()].sort((a, b) => a.name.localeCompare(b.name));
      const channelCount = channels.size;
      const overview = serverOverviewEmbed(guild, owner, channelCount);
      const reply = await interaction.editReply({
        embeds: [overview],
        components: serverInfoComponents("server", 0, 0)
      });

      let section = "server";
      let page = 0;
      const collector = reply.createMessageComponentCollector({
        componentType: ComponentType.MessageComponent,
        time: 5 * 60 * 1000
      });

      collector.on("collect", async (componentInteraction) => {
        if (componentInteraction.user.id !== interaction.user.id) {
          return componentInteraction.reply({ content: "Este menú solo lo puede usar quien ejecutó /serverinfo.", ephemeral: true });
        }

        if (componentInteraction.isStringSelectMenu()) {
          section = componentInteraction.values[0];
          page = 0;
        } else if (componentInteraction.customId === "serverinfo:previous") {
          page = Math.max(0, page - 1);
        } else if (componentInteraction.customId === "serverinfo:next") {
          const count = section === "roles" ? roleList.length : section === "emojis" ? emojiList.length : 0;
          page = Math.min(Math.max(0, Math.ceil(count / ITEMS_PER_PAGE) - 1), page + 1);
        }

        let embed;
        let count = 0;
        if (section === "roles") {
          count = roleList.length;
          embed = rolesEmbed(guild, roleList, page);
        } else if (section === "emojis") {
          count = emojiList.length;
          embed = emojisEmbed(guild, emojiList, page);
        } else {
          page = 0;
          embed = overview;
        }

        await componentInteraction.update({
          embeds: [embed],
          components: serverInfoComponents(section, page, count)
        });
      });

      collector.on("end", async () => {
        await interaction.editReply({ components: [] }).catch(() => {});
      });
      return;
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
    if (command === "lock" || command === "unlock") {
      const isLock = command === "lock";
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar canales.", COLORS.error)] });
      }
      const channel = message.mentions.channels.first() || message.channel;
      if (isLock) {
        await lockChannel(channel);
        return message.reply({ embeds: [makeEmbed("Canal bloqueado", `🔒 Se bloqueó ${channel}.`)] });
      }
      await unlockChannel(channel);
      return message.reply({ embeds: [makeEmbed("Canal desbloqueado", `🔓 Se desbloqueó ${channel}.`)] });
    }

    if (command === "purge") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return message.reply({ embeds: [makeEmbed("Permiso denegado", "Necesitas el permiso Gestionar mensajes.", COLORS.error)] });
      }
      if (!args[0] || !/^\\d+$/.test(args[0])) {
        return message.reply({ embeds: [makeEmbed("Cantidad requerida", `Usa \`${prefix}purge <cantidad>\` con un número entre 1 y 200.`, COLORS.error)] });
      }
      const amount = Number(args[0]);
      if (amount < 1 || amount > 200) {
        return message.reply({ embeds: [makeEmbed("Cantidad no válida", "La cantidad debe estar entre 1 y 200.", COLORS.error)] });
      }
      const deleted = await purgeChannel(message.channel, amount);
      return message.channel.send({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes en ${message.channel}.`)] });
    }

    if (command === "serverinfo") {
      const owner = await message.guild.fetchOwner();
      return message.reply({ embeds: [serverOverviewEmbed(message.guild, owner, message.guild.channels.cache.size)] });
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
