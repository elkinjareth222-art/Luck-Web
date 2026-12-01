const { REST, Routes, ApplicationCommandOptionType, ChannelType } = require("discord.js");
require("dotenv").config();

const channelOption = {
  name: "channel",
  description: "Canal que quieres afectar; si se omite, se usa este canal",
  type: ApplicationCommandOptionType.Channel,
  required: false,
  channel_types: [ChannelType.GuildText]
};

const commands = [
  {
    name: "lock",
    description: "Bloquea un canal (por defecto, el canal actual)",
    default_member_permissions: "16",
    options: [channelOption]
  },
  {
    name: "unlock",
    description: "Desbloquea un canal (por defecto, el canal actual)",
    default_member_permissions: "16",
    options: [channelOption]
  },
  {
    name: "purge",
    description: "Elimina mensajes del canal actual",
    default_member_permissions: "8192",
    options: [{
      name: "amount",
      description: "Cantidad de mensajes que quieres eliminar (1-200)",
      type: ApplicationCommandOptionType.Integer,
      required: true,
      min_value: 1,
      max_value: 200
    }]
  },
  { name: "serverinfo", description: "Muestra información del servidor" }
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
