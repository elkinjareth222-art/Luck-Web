const { Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ComponentType, PermissionFlagsBits } = require("discord.js");
const { AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel, VoiceConnectionStatus } = require("@discordjs/voice");
const play = require("play-dl");

const originalLogin = Client.prototype.login;
Client.prototype.login = function musicLogin(...args) {
  if (!this.__musicHandlersInstalled) {
    this.__musicHandlersInstalled = true;
    const sessions = new Map();
    const accent = 0x5865f2;

    const musicEmbed = (session) => new EmbedBuilder().setColor(accent).setTitle("🎵 Reproductor")
      .setDescription(session.current
        ? `**[${session.current.title}](${session.current.url})**\nDuración: **${session.current.duration}**\nSolicitada por: <@${session.current.requesterId}>\nCanal: <#${session.channelId}>`
        : "No se está reproduciendo ninguna canción.");
    const controls = (session) => [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`music:previous:${session.guildId}`).setEmoji("⏭️").setLabel("Anterior").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:pause:${session.guildId}`).setEmoji("▶️").setLabel("Pausar").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:resume:${session.guildId}`).setEmoji("⏸️").setLabel("Continuar").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:random:${session.guildId}`).setEmoji("⏮️").setLabel("Aleatoria").setStyle(ButtonStyle.Secondary)
    )];

    async function updatePanel(session) {
      if (session.panel) await session.panel.edit({ embeds: [musicEmbed(session)], components: controls(session) }).catch(console.error);
    }
    function stopSession(guildId) {
      const session = sessions.get(guildId);
      if (!session) return false;
      sessions.delete(guildId);
      session.transitioning = true;
      session.player.stop(true);
      if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) session.connection.destroy();
      if (session.panel) {
        const row = new ActionRowBuilder().addComponents(...controls(session)[0].components.map((b) => ButtonBuilder.from(b).setDisabled(true)));
        session.panel.edit({ embeds: [musicEmbed(session)], components: [row] }).catch(() => {});
      }
      return true;
    }
    async function searchTracks(query, requesterId) {
      const results = await play.search(query, { limit: 5, source: { youtube: "video" } });
      const tracks = results.filter((item) => item?.url && item?.title && item.type !== "playlist")
        .slice(0, 5).map((item) => ({ title: item.title, url: item.url, duration: item.durationRaw || "Desconocida", requesterId }));
      if (!tracks.length) throw new Error("No encontré resultados para esa búsqueda.");
      return tracks;
    }
    async function openSession(guild, voiceChannel, textChannel) {
      let session = sessions.get(guild.id);
      if (session && session.channelId !== voiceChannel.id) {
        stopSession(guild.id);
        session = null;
      }
      if (session) {
        session.textChannel = textChannel;
        return session;
      }
      const botMember = await guild.members.fetchMe();
      const permissions = voiceChannel.permissionsFor(botMember);
      if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
        throw new Error("Necesito Ver canal, Conectar y Hablar en tu canal de voz.");
      }
      const connection = joinVoiceChannel({ channelId: voiceChannel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, group: `music-${guild.id}` });
      const player = createAudioPlayer();
      connection.subscribe(player);
      session = { guildId: guild.id, channelId: voiceChannel.id, connection, player, textChannel, queue: [], history: [], current: null, pool: [], panel: null, transitioning: false };
      sessions.set(guild.id, session);
      connection.on("error", (error) => console.error(`[music:${guild.id}] voice connection error`, error));
      player.on("error", (error) => {
        console.error(`[music:${guild.id}] playback error`, error);
        if (!session.transitioning) advance(session);
      });
      player.on("stateChange", (before, after) => {
        if (before.status === AudioPlayerStatus.Playing && after.status === AudioPlayerStatus.Idle && !session.transitioning) advance(session);
      });
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 25_000);
      } catch (error) {
        stopSession(guild.id);
        throw new Error("No se pudo conectar al canal de voz; revisa permisos y UDP saliente del hosting.");
      }
      return session;
    }
    async function playTrack(session, track) {
      if (sessions.get(session.guildId) !== session) return;
      session.transitioning = true;
      session.current = track;
      await updatePanel(session);
      try {
        await entersState(session.connection, VoiceConnectionStatus.Ready, 20_000);
        const source = await play.stream(track.url);
        const resource = createAudioResource(source.stream, { inputType: source.type });
        session.player.play(resource);
        await entersState(session.player, AudioPlayerStatus.Playing, 20_000);
        session.transitioning = false;
        await updatePanel(session);
      } catch (error) {
        session.transitioning = false;
        console.error(`[music:${session.guildId}] no se pudo reproducir ${track.url}`, error);
        await session.textChannel.send({ embeds: [new EmbedBuilder().setColor(0xed4245).setDescription(`No se pudo reproducir **${track.title}**. Prueba otro resultado.`)] }).catch(() => {});
        advance(session);
      }
    }
    function advance(session) {
      if (sessions.get(session.guildId) !== session || session.transitioning) return;
      const next = session.queue.shift();
      if (!next) {
        session.current = null;
        updatePanel(session);
        return;
      }
      if (session.current) session.history.push(session.current);
      playTrack(session, next);
    }
    async function enqueueSelected(guild, voiceChannel, textChannel, track, candidates, panelMessage) {
      const session = await openSession(guild, voiceChannel, textChannel);
      session.pool = candidates;
      if (session.current) {
        session.queue.push(track);
        await panelMessage.edit({ content: `Añadí **${track.title}** a la cola.`, embeds: [], components: [] }).catch(() => {});
        return;
      }
      session.queue.push(...candidates.filter((candidate) => candidate.url !== track.url));
      session.panel = panelMessage;
      await session.panel.edit({ content: "", embeds: [musicEmbed(session)], components: controls(session) });
      await playTrack(session, track);
    }
    async function presentChoices({ guild, voiceChannel, textChannel, requesterId, tracks, reply }) {
      const menu = new StringSelectMenuBuilder().setCustomId("music:choose")
        .setPlaceholder("Selecciona la canción que quieres reproducir")
        .addOptions(tracks.map((track, i) => ({ label: track.title.slice(0, 95), description: `Duración: ${track.duration}`.slice(0, 100), value: String(i) })));
      const row = new ActionRowBuilder().addComponents(menu);
      const choiceEmbed = new EmbedBuilder().setColor(accent).setTitle("Resultados de búsqueda")
        .setDescription(tracks.map((track, i) => `**${i + 1}.** [${track.title}](${track.url}) — ${track.duration}`).join("\n"))
        .setFooter({ text: "Selecciona una opción en el menú. Solo quien pidió la búsqueda puede elegir." });
      const choiceMessage = await reply({ embeds: [choiceEmbed], components: [row], ephemeral: Boolean(reply.ephemeral) });
      const collector = choiceMessage.createMessageComponentCollector({ componentType: ComponentType.StringSelect, time: 60_000, max: 1 });
      collector.on("collect", async (select) => {
        if (select.user.id !== requesterId) return select.reply({ content: "Solo quien inició la búsqueda puede elegir.", ephemeral: true });
        const track = tracks[Number(select.values[0])];
        await select.deferUpdate();
        try {
          await enqueueSelected(guild, voiceChannel, textChannel, track, tracks, choiceMessage);
        } catch (error) {
          await choiceMessage.edit({ content: `No se pudo iniciar la reproducción: ${error.message}`, embeds: [], components: [] }).catch(() => {});
        }
      });
      collector.on("end", async (collected) => {
        if (!collected.size) await choiceMessage.edit({ content: "La búsqueda expiró; vuelve a pedir la canción.", components: [] }).catch(() => {});
      });
      return choiceMessage;
    }

    this.on("interactionCreate", async (interaction) => {
      try {
        if (interaction.isChatInputCommand() && interaction.commandName === "cancion") {
          const member = await interaction.guild.members.fetch(interaction.user.id);
          if (!member.voice.channel) return interaction.reply({ content: "Únete primero a un canal de voz.", ephemeral: true });
          await interaction.deferReply({ ephemeral: true });
          const tracks = await searchTracks(interaction.options.getString("cancion", true), interaction.user.id);
          return presentChoices({ guild: interaction.guild, voiceChannel: member.voice.channel, textChannel: interaction.channel, requesterId: interaction.user.id, tracks, reply: (payload) => interaction.editReply(payload) });
        }
        if (interaction.isChatInputCommand() && interaction.commandName === "stop") {
          const stopped = stopSession(interaction.guildId);
          return interaction.reply({ content: stopped ? "⏹️ Música detenida; salí del canal de voz." : "No hay música activa.", ephemeral: true });
        }
        if (interaction.isStringSelectMenu() && interaction.customId === "music:choose") return;
        if (!interaction.isButton() || !interaction.customId.startsWith("music:")) return;
        const [, action, guildId] = interaction.customId.split(":");
        const session = sessions.get(guildId);
        if (!session) return interaction.reply({ content: "La sesión de música terminó.", ephemeral: true });
        if (interaction.guildId !== guildId) return interaction.reply({ content: "Este control es de otro servidor.", ephemeral: true });
        if (action === "pause") return interaction.reply({ content: session.player.pause() ? "⏸️ Pausada." : "No hay audio reproduciéndose.", ephemeral: true });
        if (action === "resume") return interaction.reply({ content: session.player.unpause() ? "▶️ Reanudada." : "No estaba pausada.", ephemeral: true });
        if (action === "previous") {
          const previous = session.history.pop();
          if (!previous) return interaction.reply({ content: "No hay canción anterior.", ephemeral: true });
          if (session.current) session.queue.unshift(session.current);
          session.transitioning = true;
          session.player.stop(true);
          await interaction.reply({ content: "⏮️ Volviendo a la anterior.", ephemeral: true });
          return playTrack(session, previous);
        }
        if (action === "random") {
          const choices = session.pool.filter((track) => track.url !== session.current?.url);
          if (!choices.length) return interaction.reply({ content: "No hay otro resultado para elegir.", ephemeral: true });
          const random = choices[Math.floor(Math.random() * choices.length)];
          if (session.current) session.history.push(session.current);
          session.transitioning = true;
          session.player.stop(true);
          await interaction.reply({ content: "🔀 Cambiando canción.", ephemeral: true });
          return playTrack(session, random);
        }
      } catch (error) {
        console.error("Music interaction failed:", error);
        if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: error.message || "Error de reproducción.", ephemeral: true }).catch(() => {});
      }
    });

    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot) return;
      const match = message.content.trim().match(/^([.!])\s*(.+)$/s);
      if (!match) return;
      const query = match[2].trim();
      const firstWord = query.split(/\s+/)[0].toLowerCase();
      if (match[1] === "!" && ["ban", "kick", "lock", "unlock", "purge", "serverinfo", "sorteo", "stop"].includes(firstWord)) return;
      const member = await message.guild.members.fetch(message.author.id).catch(() => null);
      if (!member?.voice.channel) return message.reply("Únete primero a un canal de voz para pedir música.");
      try {
        const tracks = await searchTracks(query, message.author.id);
        return presentChoices({
          guild: message.guild, voiceChannel: member.voice.channel, textChannel: message.channel,
          requesterId: message.author.id, tracks,
          reply: (payload) => message.channel.send({ ...payload, ephemeral: undefined })
        });
      } catch (error) {
        console.error("Prefix music search failed:", error);
        return message.reply(`No pude buscar la canción: ${error.message}`);
      }
    });
  }
  return originalLogin.apply(this, args);
};
