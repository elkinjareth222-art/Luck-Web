require("dotenv").config();

const {
  ChannelType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits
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

function makeEmbed(title, description, color = COLORS.success) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp();
}

async function lockChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) {
    throw new Error("El canal debe ser un canal de texto.");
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
    throw new Error("El canal debe ser un canal de texto.");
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
    throw new Error("El canal debe ser un canal de texto.");
  }
  if (!Number.isInteger(amount) || amount < 1 || amount > 200) {
    throw new Error("La cantidad debe estar entre 1 y 200.");
  }

  const messages = await channel.messages.fetch({ limit: amount });
  const messageList = [...messages.values()];
  let deleted = 0;

  for (let index = 0; index < messageList.length; index += 100) {
    const batch = messageList.slice(index, index + 100);
    const result = await channel.bulkDelete(batch, true);
    deleted += result.size;
  }

  return deleted;
}

function serverInfoEmbed(guild, owner) {
  return new EmbedBuilder()
    .setTitle(`Información de ${guild.name}`)
    .setColor(COLORS.info)
    .setThumbnail(guild.iconURL({ size: 256 }))
    .addFields(
      { name: "ID", value: guild.id, inline: true },
      { name: "Propietario", value: owner.user.tag, inline: true },
      { name: "Miembros", value: `${guild.memberCount}`, inline: true },
      { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
    )
    .setTimestamp();
}

client.once("ready", () => {
  console.log(`${client.user.tag} está conectado.`);
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === "lock") {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes permiso para bloquear canales.", COLORS.error)], ephemeral: true });
      }

      await interaction.deferReply();
      const channel = interaction.options.getChannel("channel") || interaction.channel;
      await lockChannel(channel);
      return interaction.editReply({ embeds: [makeEmbed("Canal bloqueado", `🔒 Se bloqueó ${channel}.`)] });
    }

    if (interaction.commandName === "unlock") {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes permiso para desbloquear canales.", COLORS.error)], ephemeral: true });
      }

      await interaction.deferReply();
      const channel = interaction.options.getChannel("channel") || interaction.channel;
      await unlockChannel(channel);
      return interaction.editReply({ embeds: [makeEmbed("Canal desbloqueado", `🔓 Se desbloqueó ${channel}.`)] });
    }

    if (interaction.commandName === "purge") {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes permiso para eliminar mensajes.", COLORS.error)], ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });
      const amount = interaction.options.getInteger("amount", true);
      const deleted = await purgeChannel(interaction.channel, amount);
      return interaction.editReply({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes.`)] });
    }

    if (interaction.commandName === "serverinfo") {
      await interaction.deferReply();
      const owner = await interaction.guild.fetchOwner();
      return interaction.editReply({ embeds: [serverInfoEmbed(interaction.guild, owner)] });
    }
  } catch (error) {
    console.error(error);
    const embed = makeEmbed("No se pudo completar el comando", error.message || "Ocurrió un error inesperado.", COLORS.error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ embeds: [embed] }).catch(() => {});
    } else {
      await interaction.reply({ embeds: [embed], ephemeral: true }).catch(() => {});
    }
  }
});

client.on("messageCreate", async (message) => {
  if (message.author.bot || !message.guild) return;

  const [rawCommand, ...args] = message.content.trim().split(/\s+/);
  if (!rawCommand?.toLowerCase().startsWith(prefix)) return;

  const command = rawCommand.slice(prefix.length).toLowerCase();

  try {
    if (command === "lock") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return message.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes permiso para bloquear canales.", COLORS.error)] });
      }

      const channel = message.mentions.channels.first() || message.channel;
      await lockChannel(channel);
      return message.reply({ embeds: [makeEmbed("Canal bloqueado", `🔒 Se bloqueó ${channel}.`)] });
    }

    if (command === "unlock") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return message.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes permiso para desbloquear canales.", COLORS.error)] });
      }

      const channel = message.mentions.channels.first() || message.channel;
      await unlockChannel(channel);
      return message.reply({ embeds: [makeEmbed("Canal desbloqueado", `🔓 Se desbloqueó ${channel}.`)] });
    }

    if (command === "purge") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return message.reply({ embeds: [makeEmbed("Permiso denegado", "No tienes permiso para eliminar mensajes.", COLORS.error)] });
      }

      if (!args[0] || !/^\d+$/.test(args[0])) {
        return message.reply({ embeds: [makeEmbed("Cantidad requerida", "Usa `!purge <cantidad>` con un número entre 1 y 200.", COLORS.error)] });
      }

      const amount = Number(args[0]);
      if (amount < 1 || amount > 200) {
        return message.reply({ embeds: [makeEmbed("Cantidad no válida", "La cantidad debe estar entre 1 y 200.", COLORS.error)] });
      }

      const deleted = await purgeChannel(message.channel, amount);
      return message.channel.send({ embeds: [makeEmbed("Limpieza completada", `🧹 Se eliminaron ${deleted} mensajes.`)] });
    }

    if (command === "serverinfo") {
      const owner = await message.guild.fetchOwner();
      return message.reply({ embeds: [serverInfoEmbed(message.guild, owner)] });
    }
  } catch (error) {
    console.error(error);
    await message.reply({ embeds: [makeEmbed("No se pudo completar el comando", error.message || "Ocurrió un error inesperado.", COLORS.error)] }).catch(() => {});
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error("Falta configurar DISCORD_TOKEN.");
  process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);
