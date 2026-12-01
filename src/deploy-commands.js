const { REST, Routes } = require("discord.js");
require("dotenv").config();

const commands = [
  {
    name: "lock",
    description: "Bloquea un canal",
    default_member_permissions: "16",
    options: [{ name: "channel", description: "Canal que quieres bloquear", type: 7, required: false }]
  },
  {
    name: "unlock",
    description: "Desbloquea un canal",
    default_member_permissions: "16",
    options: [{ name: "channel", description: "Canal que quieres desbloquear", type: 7, required: false }]
  },
  {
    name: "purge",
    description: "Elimina mensajes de un canal",
    default_member_permissions: "8192",
    options: [{ name: "amount", description: "Cantidad de mensajes (1-200)", type: 4, required: true, min_value: 1, max_value: 200 }]
  },
  {
    name: "serverinfo",
    description: "Muestra información del servidor"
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
    await rest.put(
      Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID),
      { body: commands }
    );
    console.log("Comandos registrados correctamente en el servidor indicado.");
  } catch (error) {
    console.error("No se pudieron registrar los comandos:", error);
    process.exit(1);
  }
})();
