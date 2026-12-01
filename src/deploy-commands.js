const { REST, Routes, ApplicationCommandOptionType, ChannelType } = require("discord.js");
require("dotenv").config();

const channelOption = { name: "channel", description: "Canal que quieres afectar; si se omite, se usa este canal", type: ApplicationCommandOptionType.Channel, required: false, channel_types: [ChannelType.GuildText] };
const targetOption = { name: "usuario", description: "Usuario al que se aplicará la acción", type: ApplicationCommandOptionType.User, required: true };
const reasonOption = { name: "razon", description: "Motivo de la acción", type: ApplicationCommandOptionType.String, required: false, max_length: 500 };
const giveawayOptions = [
  { name: "winners", description: "Cantidad de ganadores (1–10)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 10 },
  { name: "time", description: "Cuánto durará el sorteo", type: ApplicationCommandOptionType.String, required: true, choices: [
    { name: "1 minuto", value: "1m" }, { name: "1 hora", value: "1h" }, { name: "1 día", value: "1d" }, { name: "1 semana", value: "1w" }
  ] },
  { name: "premio", description: "Premio del sorteo", type: ApplicationCommandOptionType.String, required: true, max_length: 200 },
  { name: "owner", description: "Miembro que entrega el premio (opcional)", type: ApplicationCommandOptionType.User, required: false },
  { name: "rol_requerido", description: "Solo este rol podrá participar (opcional)", type: ApplicationCommandOptionType.Role, required: false }
];
const commands = [
  { name: "ban", description: "Banea a un usuario del servidor", default_member_permissions: "4", options: [targetOption, reasonOption] },
  { name: "kick", description: "Expulsa a un usuario del servidor", default_member_permissions: "2", options: [targetOption, reasonOption] },
  { name: "lock", description: "Bloquea un canal (por defecto, el actual)", default_member_permissions: "16", options: [channelOption] },
  { name: "unlock", description: "Desbloquea un canal (por defecto, el actual)", default_member_permissions: "16", options: [channelOption] },
  { name: "purge", description: "Elimina mensajes del canal actual", default_member_permissions: "8192", options: [{ name: "amount", description: "Cantidad de mensajes (1-200)", type: ApplicationCommandOptionType.Integer, required: true, min_value: 1, max_value: 200 }] },
  { name: "serverinfo", description: "Muestra información del servidor" },
  { name: "lector", description: "Lee mensajes nuevos del chat de un canal de voz", options: [{ name: "channel", description: "Canal de voz (si se omite, usa donde estás)", type: ApplicationCommandOptionType.Channel, required: false, channel_types: [ChannelType.GuildVoice] }] },
  { name: "detenerlector", description: "Detiene el lector de mensajes de voz" },
  { name: "cookiegame", description: "Sé el primero en pulsar la 🍪" },
  { name: "sorteo", description: "Crea un sorteo con botón para participar", default_member_permissions: "32", options: giveawayOptions },
  { name: "cancion", description: "Busca y reproduce música en tu canal de voz", options: [{ name: "cancion", description: "Nombre o enlace de la canción", type: ApplicationCommandOptionType.String, required: true, max_length: 200 }] },
  { name: "stop", description: "Detiene la música y desconecta el bot del canal de voz" }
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
