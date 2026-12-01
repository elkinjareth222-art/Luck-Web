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

  const deleted = await channel.bulkDelete(amount, true);
  return deleted.size;
}

client.once("ready", () => {
  console.log(`${client.user.tag} está conectado.`);
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === "lock") {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ content: "No tienes permiso para bloquear canales.", ephemeral: true });
      }

      const channel = interaction.options.getChannel("channel") || interaction.channel;
      await lockChannel(channel);
      await interaction.reply(`🔒 Canal <#${channel.id}> bloqueado.`);
    }

    if (interaction.commandName === "unlock") {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ content: "No tienes permiso para desbloquear canales.", ephemeral: true });
      }

      const channel = interaction.options.getChannel("channel") || interaction.channel;
      await unlockChannel(channel);
      await interaction.reply(`🔓 Canal <#${channel.id}> desbloqueado.`);
    }

    if (interaction.commandName === "purge") {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.reply({ content: "No tienes permiso para eliminar mensajes.", ephemeral: true });
      }

      const amount = interaction.options.getInteger("amount", true);
      if (amount < 1 || amount > 200) {
        return interaction.reply({ content: "La cantidad debe estar entre 1 y 200.", ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });
      const deleted = await purgeChannel(interaction.channel, amount);
      await interaction.editReply(`🧹 Se eliminaron ${deleted} mensajes.`);
    }

    if (interaction.commandName === "serverinfo") {
      const guild = interaction.guild;
      const owner = await guild.fetchOwner();
      const embed = new EmbedBuilder()
        .setTitle(guild.name)
        .setColor(0x5865F2)
        .setThumbnail(guild.iconURL({ size: 256 }))
        .addFields(
          { name: "ID", value: guild.id, inline: true },
          { name: "Propietario", value: `${owner.user.tag}`, inline: true },
          { name: "Miembros", value: `${guild.memberCount}`, inline: true },
          { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
        );

      await interaction.reply({ embeds: [embed] });
    }
  } catch (error) {
    console.error(error);
    const message = "Ocurrió un error al ejecutar el comando.";
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message).catch(() => {});
    } else {
      await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
    }
  }
});

client.on("messageCreate", async (message) => {
  if (message.author.bot || !message.guild) return;

  const [rawCommand, ...args] = message.content.trim().split(/\s+/);
  if (!rawCommand.toLowerCase().startsWith(prefix)) return;

  const command = rawCommand.slice(prefix.length).toLowerCase();

  try {
    if (command === "lock") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return message.reply("No tienes permiso para bloquear canales.");
      }

      const channel = message.mentions.channels.first() || message.channel;
      await lockChannel(channel);
      await message.reply(`🔒 Canal <#${channel.id}> bloqueado.`);
    }

    if (command === "unlock") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return message.reply("No tienes permiso para desbloquear canales.");
      }

      const channel = message.mentions.channels.first() || message.channel;
      await unlockChannel(channel);
      await message.reply(`🔓 Canal <#${channel.id}> desbloqueado.`);
    }

    if (command === "purge") {
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return message.reply("No tienes permiso para eliminar mensajes.");
      }

      if (!args[0] || !/^\d+$/.test(args[0])) {
        return message.reply("Debes indicar una cantidad entre 1 y 200.");
      }

      const amount = Number(args[0]);
      if (amount < 1 || amount > 200) {
        return message.reply("La cantidad debe estar entre 1 y 200.");
      }

      const deleted = await purgeChannel(message.channel, amount);
      await message.channel.send(`🧹 Se eliminaron ${deleted} mensajes.`);
    }

    if (command === "serverinfo") {
      const guild = message.guild;
      const owner = await guild.fetchOwner();
      const embed = new EmbedBuilder()
        .setTitle(guild.name)
        .setColor(0x5865F2)
        .setThumbnail(guild.iconURL({ size: 256 }))
        .addFields(
          { name: "ID", value: guild.id, inline: true },
          { name: "Propietario", value: owner.user.tag, inline: true },
          { name: "Miembros", value: `${guild.memberCount}`, inline: true },
          { name: "Creado", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: false }
        );

      await message.reply({ embeds: [embed] });
    }
  } catch (error) {
    console.error(error);
    await message.reply("Ocurrió un error al ejecutar el comando.");
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error("Falta configurar DISCORD_TOKEN.");
  process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);
