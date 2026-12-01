const { REST, Routes } = require("discord.js");
const dotenv = require("dotenv");

dotenv.config();

const commands = [
  {
    name: "lock",
    description: "Bloquea un canal",
    dm_permission: false,
    default_member_permissions: "1",
    options: [{ name: "channel", description: "Canal que quieres bloquear", type: 7, required: false }]
  },
  {
    name: "unlock",
    description: "Desbloquea un canal",
    dm_permission: false,
    default_member_permissions: "1",
    options: [{ name: "channel", description: "Canal que quieres desbloquear", type: 7, required: false }]
  },
  {
    name: "purge",
    description: "Elimina mensajes de un canal",
    dm_permission: false,
    default_member_permissions: "32",
    options: [{ name: "amount", description: "Cantidad de mensajes (1-200)", type: 4, required: true, min_value: 1, max_value: 200 }]
  },
  {
    name: "serverinfo",
    description: "Muestra información del servidor",
    dm_permission: false
  }
];

const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    if (!process.env.DISCORD_TOKEN || !process.env.DISCORD_CLIENT_ID) {
      throw new Error("Configura DISCORD_TOKEN y DISCORD_CLIENT_ID.");
    }

    await rest.put(
      Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, process.env.DISCORD_GUILD_ID),
      { body: commands }
    );

    console.log("Comandos registrados correctamente.");
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
})();
