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

// Include /mute when the existing npm run deploy script replaces guild commands.
REST.prototype.put = function putWithMute(route, options) {
  const body = options?.body;
  if (Array.isArray(body) && body.some((command) => command.name === "ticket")) {
    const commands = body.filter((command) => command.name !== "mute");
    return originalPut.call(this, route, { ...options, body: [...commands, MUTE_COMMAND] });
  }
  return originalPut.call(this, route, options);
};

function parseDuration(input) {
  const match = input.trim().toLowerCase().match(/^(\d+)(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|month|months|mes|meses)$/);
  if (!match) throw new Error("Duración inválida. Usa un formato como 20m, 40h, 5d o 2w.");
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error("La duración debe ser un número entero mayor que cero.");
  const unit = match[2];
  const multiplier = /^(m|min|mins|minute|minutes)$/.test(unit) ? 60_000
    : /^(h|hr|hrs|hour|hours)$/.test(unit) ? 3_600_000
      : /^(d|day|days)$/.test(unit) ? 86_400_000
        : /^(w|week|weeks)$/.test(unit) ? 7 * 86_400_000
          : 30 * 86_400_000;
  const durationMs = amount * multiplier;
  const maxDuration = 28 * 86_400_000;
  if (!Number.isSafeInteger(durationMs) || durationMs > maxDuration) {
    throw new Error("Discord permite silenciar como máximo 28 días. Reduce la duración (por ejemplo, 4w).");
  }
  return durationMs;
}

Client.prototype.login = function muteLogin(...args) {
  if (!this.__muteHandlerInstalled) {
    this.__muteHandlerInstalled = true;
    this.on("interactionCreate", async (interaction) => {
      if (!interaction.isChatInputCommand() || interaction.commandName !== "mute") return;
      try {
        if (!interaction.inGuild()) return interaction.reply({ content: "Este comando solo funciona dentro de un servidor.", ephemeral: true });
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
          return interaction.reply({ content: "Necesitas el permiso Moderar miembros para usar /mute.", ephemeral: true });
        }
        const user = interaction.options.getUser("usuario", true);
        if (user.id === interaction.user.id) return interaction.reply({ content: "No puedes silenciarte a ti mismo.", ephemeral: true });
        if (user.bot) return interaction.reply({ content: "No se puede silenciar a un bot con este comando.", ephemeral: true });
        const durationMs = parseDuration(interaction.options.getString("duracion", true));
        const reason = interaction.options.getString("razon")?.trim() || `Silenciado por ${interaction.user.tag}`;
        await interaction.deferReply({ ephemeral: true });
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.editReply({ content: "Ese usuario no pertenece a este servidor." });
        if (!member.moderatable) return interaction.editReply({ content: "No puedo silenciar a ese miembro. Revisa el rol del bot y la jerarquía de roles." });
        await member.timeout(durationMs, reason);
        const until = Math.floor((Date.now() + durationMs) / 1000);
        const embed = new EmbedBuilder().setColor(0xed4245).setTitle("Miembro silenciado")
          .setDescription(`${user} fue silenciado por ${interaction.user}.`)
          .addFields({ name: "Duración", value: `<t:${until}:R>`, inline: true }, { name: "Motivo", value: reason.slice(0, 1000), inline: false })
          .setTimestamp();
        return interaction.editReply({ embeds: [embed] });
      } catch (error) {
        console.error("[mute] command error:", error);
        const content = error.message || "No se pudo silenciar al miembro.";
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content }).catch(() => {});
        else await interaction.reply({ content, ephemeral: true }).catch(() => {});
      }
    });
  }
  return originalLogin.apply(this, args);
};
