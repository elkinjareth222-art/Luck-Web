const {
  Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  RoleSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType,
  PermissionFlagsBits, ApplicationCommandOptionType, REST, Routes
} = require("discord.js");
const fs = require("node:fs/promises");
const path = require("node:path");

const CONFIG_FILE = path.join(process.env.TICKET_DATA_DIR || process.cwd(), "ticket-config.json");
const originalLogin = Client.prototype.login;

function installTicketHandlers(client) {
  if (client.__ticketHandlersInstalled) return;
  client.__ticketHandlersInstalled = true;
  const configs = new Map();
  const creationQueues = new Map();

  const getConfig = (guildId) => configs.get(guildId) || { supportRoleIds: [], categoryId: null };
  const saveConfig = async (guildId, config) => {
    configs.set(guildId, config);
    const serialized = Object.fromEntries(configs);
    await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
    await fs.writeFile(CONFIG_FILE, JSON.stringify(serialized, null, 2), "utf8");
  };
  const loadConfig = async () => {
    try {
      const data = JSON.parse(await fs.readFile(CONFIG_FILE, "utf8"));
      for (const [guildId, config] of Object.entries(data)) {
        configs.set(guildId, {
          supportRoleIds: Array.isArray(config.supportRoleIds) ? config.supportRoleIds.slice(0, 5) : [],
          categoryId: typeof config.categoryId === "string" ? config.categoryId : null
        });
      }
    } catch (error) {
      if (error.code !== "ENOENT") console.error("[tickets] No se pudo leer ticket-config.json:", error);
    }
  };
  const canManageTickets = (interaction) => interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels);
  const configurationEmbed = (guildId, note = "") => {
    const config = getConfig(guildId);
    const roles = config.supportRoleIds.length ? config.supportRoleIds.map((id) => `<@&${id}>`).join(", ") : "Sin roles asignados";
    const category = config.categoryId ? `<#${config.categoryId}>` : "Se creará automáticamente **TicKet**";
    return new EmbedBuilder().setColor(0x5865f2).setTitle("Configuración privada de tickets")
      .setDescription(`${note ? `${note}\n\n` : ""}**Roles de soporte (máximo 5):** ${roles}\n**Categoría:** ${category}\n\nSelecciona los roles y la categoría abajo. Los cambios se guardan automáticamente.`);
  };
  const configurationComponents = () => {
    const roleMenu = new RoleSelectMenuBuilder().setCustomId("ticket:config:roles")
      .setPlaceholder("Selecciona hasta 5 roles de soporte").setMinValues(1).setMaxValues(5);
    const categoryMenu = new ChannelSelectMenuBuilder().setCustomId("ticket:config:category")
      .setPlaceholder("Selecciona la categoría de tickets").setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1);
    const actions = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("ticket:config:clear-roles").setLabel("Quitar roles").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("ticket:config:clear-category").setLabel("Usar TicKet automática").setStyle(ButtonStyle.Secondary)
    );
    return [new ActionRowBuilder().addComponents(roleMenu), new ActionRowBuilder().addComponents(categoryMenu), actions];
  };

  async function nextTicketNumber(guild) {
    await guild.channels.fetch();
    let highest = 0;
    for (const channel of guild.channels.cache.values()) {
      const match = channel.name?.match(/^(\d+)-ticket-/i);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    if (highest >= 100000) throw new Error("Se alcanzó el límite de 100000 tickets.");
    return highest + 1;
  }
  function safeChannelPart(value) {
    return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "usuario";
  }
  async function createTicket(interaction, label) {
    const guild = interaction.guild;
    const config = getConfig(guild.id);
    const botMember = await guild.members.fetchMe();
    if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new Error("El bot necesita el permiso Gestionar canales para crear tickets.");
    }

    let category = null;
    if (config.categoryId) {
      category = await guild.channels.fetch(config.categoryId).catch(() => null);
      if (!category || category.type !== ChannelType.GuildCategory) {
        throw new Error("La categoría configurada ya no existe. Ejecuta /ticket configurar para elegir otra.");
      }
    } else {
      category = guild.channels.cache.find((ch) => ch.type === ChannelType.GuildCategory && ch.name.toLowerCase() === "ticket");
      if (!category) category = await guild.channels.create({
        name: "TicKet", type: ChannelType.GuildCategory,
        reason: `Categoría automática de tickets solicitada por ${interaction.user.tag}`
      });
    }

    const roleIds = config.supportRoleIds.filter((id) => guild.roles.cache.has(id));
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
      { id: botMember.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
      ...roleIds.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }))
    ];
    const ticketNumber = await nextTicketNumber(guild);
    const name = `${ticketNumber}-ticket-${safeChannelPart(interaction.user.username)}`.slice(0, 100);
    const channel = await guild.channels.create({
      name, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: overwrites,
      topic: `Ticket ${ticketNumber} | Abierto por ${interaction.user.id} | Tipo: ${label}`,
      reason: `Ticket de soporte ${ticketNumber} abierto por ${interaction.user.tag}`
    });
    const closeButton = new ButtonBuilder().setCustomId(`ticket:close:${interaction.user.id}`)
      .setLabel("Cerrar ticket").setEmoji("🔒").setStyle(ButtonStyle.Danger);
    const roleMentions = roleIds.map((id) => `<@&${id}>`).join(" ");
    await channel.send({
      content: `${interaction.user} abrió un ticket de **${label}**.${roleMentions ? `\n${roleMentions}` : ""}\nDescribe tu solicitud y el equipo te atenderá aquí.`,
      components: [new ActionRowBuilder().addComponents(closeButton)],
      allowedMentions: { users: [interaction.user.id], roles: roleIds }
    });
    return channel;
  }

  client.on("interactionCreate", async (interaction) => {
    try {
      if (!interaction.isChatInputCommand() || interaction.commandName !== "ticket") return;
      if (!interaction.inGuild()) return interaction.reply({ content: "Los tickets solo funcionan dentro de un servidor.", ephemeral: true });
      if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales para configurar o publicar tickets.", ephemeral: true });

      const subcommand = interaction.options.getSubcommand();
      if (subcommand === "configurar") {
        return interaction.reply({ embeds: [configurationEmbed(interaction.guildId)], components: configurationComponents(), ephemeral: true });
      }
      if (subcommand === "panel") {
        const description = interaction.options.getString("descripcion") || "Selecciona el tipo de solicitud para abrir un ticket privado.";
        const buttons = [1, 2, 3, 4].map((n) => interaction.options.getString(`boton${n}`)).filter(Boolean);
        if (!buttons.length) return interaction.reply({ content: "Indica al menos un botón (boton1, boton2, boton3 o boton4).", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const rows = [];
        for (let offset = 0; offset < buttons.length; offset += 5) {
          rows.push(new ActionRowBuilder().addComponents(buttons.slice(offset, offset + 5).map((label, index) => {
            const buttonIndex = offset + index;
            return new ButtonBuilder().setCustomId(`ticket:open:${buttonIndex}`).setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Primary);
          })));
        }
        const panel = await interaction.channel.send({
          embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle("🎫 Tickets de soporte").setDescription(description.slice(0, 4000))],
          components: rows
        });
        return interaction.editReply({ content: `Panel publicado correctamente: ${panel.url}` });
      }
    } catch (error) {
      console.error("[tickets] command error:", error);
      const response = { content: error.message || "No se pudo completar el comando de tickets.", ephemeral: true };
      if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => {});
      else await interaction.reply(response).catch(() => {});
    }
  });

  client.on("interactionCreate", async (interaction) => {
    try {
      if (!interaction.inGuild()) return;
      if (interaction.isRoleSelectMenu() && interaction.customId === "ticket:config:roles") {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        const config = { ...getConfig(interaction.guildId), supportRoleIds: interaction.values.slice(0, 5) };
        await saveConfig(interaction.guildId, config);
        await interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Roles de soporte guardados.")], components: configurationComponents() });
        return;
      }
      if (interaction.isChannelSelectMenu() && interaction.customId === "ticket:config:category") {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        const config = { ...getConfig(interaction.guildId), categoryId: interaction.values[0] };
        await saveConfig(interaction.guildId, config);
        await interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Categoría guardada.")], components: configurationComponents() });
        return;
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:config:")) {
        if (!canManageTickets(interaction)) return interaction.reply({ content: "Necesitas Gestionar canales.", ephemeral: true });
        const config = { ...getConfig(interaction.guildId) };
        if (interaction.customId === "ticket:config:clear-roles") config.supportRoleIds = [];
        else if (interaction.customId === "ticket:config:clear-category") config.categoryId = null;
        else return;
        await saveConfig(interaction.guildId, config);
        return interaction.update({ embeds: [configurationEmbed(interaction.guildId, "Configuración actualizada.")], components: configurationComponents() });
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:open:")) {
        await interaction.deferReply({ ephemeral: true });
        const index = Number(interaction.customId.split(":")[2]);
        const label = interaction.component.label || `Soporte ${index + 1}`;
        const guildId = interaction.guildId;
        const previous = creationQueues.get(guildId) || Promise.resolve();
        const task = previous.catch(() => {}).then(() => createTicket(interaction, label));
        creationQueues.set(guildId, task);
        try {
          const channel = await task;
          await interaction.editReply({ content: `Tu ticket **${channel.name}** está listo: ${channel}` });
        } finally {
          if (creationQueues.get(guildId) === task) creationQueues.delete(guildId);
        }
        return;
      }
      if (interaction.isButton() && interaction.customId.startsWith("ticket:close:")) {
        const openerId = interaction.customId.split(":")[2];
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        const isSupport = member && getConfig(interaction.guildId).supportRoleIds.some((id) => member.roles.cache.has(id));
        if (interaction.user.id !== openerId && !isSupport && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
          return interaction.reply({ content: "Solo quien abrió el ticket o el equipo de soporte puede cerrarlo.", ephemeral: true });
        }
        await interaction.deferUpdate();
        await interaction.channel.permissionOverwrites.edit(openerId, { SendMessages: false });
        const closedButton = ButtonBuilder.from(interaction.component).setDisabled(true).setLabel("Ticket cerrado");
        await interaction.message.edit({ content: `🔒 Ticket cerrado por ${interaction.user}.`, components: [new ActionRowBuilder().addComponents(closedButton)] });
      }
    } catch (error) {
      console.error("[tickets] component error:", error);
      const response = { content: error.message || "No se pudo completar esa acción del ticket.", ephemeral: true };
      if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => {});
      else await interaction.reply(response).catch(() => {});
    }
  });

  void loadConfig();
}

Client.prototype.login = function ticketLogin(...args) {
  installTicketHandlers(this);
  return originalLogin.apply(this, args);
};

// Register this command using `npm run deploy`.
require("dotenv").config();
(async () => {
  if (require.main !== module) return;
  const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
  if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !DISCORD_GUILD_ID) {
    console.error("Configura DISCORD_TOKEN, DISCORD_CLIENT_ID y DISCORD_GUILD_ID para desplegar comandos.");
    process.exitCode = 1;
  }
})();
