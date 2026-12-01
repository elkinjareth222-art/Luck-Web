const { REST, Routes, ApplicationCommandOptionType, ChannelType } = require("discord.js");
require("dotenv").config();

const channelOption = {
  name: "channel",
  description: "Canal que quieres afectar; si se omite, se usa este canal",
  type: ApplicationCommandOptionType.Channel,
  required: false,
  channel_types: [ChannelType.GuildText]
};

const targetOption = {
  name: "usuario",
  description: "Usuario al que se aplicará la acción",
  type: ApplicationCommandOptionType.User,
  required: true
};

const reasonOption = {
  name: "razon",
  description: "Motivo de la acción",
  type: ApplicationCommandOptionType.String,
  required: false,
  max_length: 500
};

const commands = [
  { name: "ban", description: "Banea a un usuario del servidor", default_member_permissions: "4", options: [targetOption, reasonOption] },
  { name: "kick", description: "Expulsa a un usuario del servidor", default_member_permissions: "2", options: [targetOption, reasonOption] },
  { name: "lock", description: "Bloquea un canal (por defecto, el canal actual)", default_member_permissions: "16", options: [channelOption] },
  { name: "unlock", description: "Desbloquea un canal (por defecto, el canal actual)", default_member_permissions: "16", options: [channelOption] },
  {
    name: "purge", description: "Elimina mensajes del canal actual", default_member_permissions: "8192",
    options: [{ name: "amount", description: "Cantidad de mensajes que quieres eliminar (1-200)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 200 }]
  },
  { name: "serverinfo", description: "Muestra información del servidor" },
  {
    name: "lector",
    description: "Lee los mensajes del canal de voz seleccionado con voz masculina",
    dm_permission: false,
    options: [{
      name: "channel",
      description: "Canal de voz donde se conectará el bot",
      type: ApplicationCommandOptionType.Channel,
      required: false,
      channel_types: [ChannelType.GuildVoice, ChannelType.GuildStageVoice]
    }]
  }
];

(async () => {
  const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
  if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !DISCORD_GUILD_ID) {
    console.error("Configura DISCORD_TOKEN, DISCORD_CLIENT_ID y DISCORD_GUILD_ID.");
    process.exit(1);
  }
  try {
    const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);
    await rest.put(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), { body: commands });
    console.log("Comandos registrados correctamente en el servidor indicado.");
  } catch (error) {
    console.error("No se pudieron registrar los comandos:", error);
    process.exit(1);
  }
})();
