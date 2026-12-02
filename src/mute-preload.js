const { Client, EmbedBuilder, PermissionFlagsBits, REST } = require("discord.js");

const originalLogin = Client.prototype.login;
const originalPut = REST.prototype.put;
const MODERATE_MEMBERS_PERMISSION = "1099511627776";
const MUTE_COMMAND = {
  name: "mute",
  description: "Silencia temporalmente a un miembro del servidor",
  default_member_permissions: MODERATE_MEMBERS_PERMISSION,
  options: [
    { name: "usuario", description: "Miembro que quieres silenciar", type: 6, required: true },
    { name: "duracion", description: "Ejemplos: 20m, 40h, 5d, 2w (máximo 28d)", type: 3, required: true, min_length: 2, max_length: 12 },
    { name: "razon", description: "Motivo del silencio", type: 3, required: false, max_length: 500 }
  ]
};

REST.prototype.put = function putWithMute(route, options) {
  const body = options?.body;
  if (Array.isArray(body) && body.some((command) => command.name === "ticket")) {
    const commands = body.filter((command) => command.name !== "mute");
    return originalPut.call(this, route, { ...options, body: [...commands, MUTE_COMMAND] });
  }
  return originalPut.call(this, route, options);
};

function parseDuration(input) {
  const match = String(input).trim().toLowerMatch?.() || String(input).trim().toLowerCase().match(/^(.+)$/);
}
