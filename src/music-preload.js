// Set FFmpeg before loading voice/prism-media so non-Opus sources can be transcoded.
try {
  const ffmpegPath = require("ffmpeg-static");
  if (ffmpegPath) process.env.FFMPEG_PATH = ffmpegPath;
} catch (error) {
  console.error("[music] ffmpeg-static is unavailable:", error.message);
}

const {
  Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, PermissionFlagsBits
} = require("discord.js");
const {
  AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState,
  joinVoiceChannel, VoiceConnectionStatus
} = require("@discordjs/voice");
const play = require("play-dl");
const crypto = require("node:crypto");

const originalLogin = Client.prototype.login;
Client.prototype.login = function musicLogin(...args) {
  if (!this.__musicHandlersInstalled) {
    this.__musicHandlersInstalled = true;
    const sessions = new Map();
    const pendingChoices = new Map();
    const color = 0x5865f2;

    const musicEmbed = (session) => new EmbedBuilder().setColor(color).setTitle("🎵 Reproductor")
      .setDescription(session.current
        ? `**[${session.current.title}](${session.current.url})**\nDuración: **${session.current.duration}**\nSolicitada por: <@${session.current.requesterId}>\nCanal: <#${session.channelId}>`
        : "No se está reproduciendo ninguna canción.")
      .setTimestamp();

    const controls = (session) => [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`music:previous:${session.guildId}`).setEmoji("⏮️").setLabel("Anterior").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:pause:${session.guildId}`).setEmoji("⏸️").setLabel("Pausar").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:resume:${session.guildId}`).setEmoji("▶️").setLabel("Continuar").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:random:${session.guildId}`).setEmoji("🔀").setLabel("Aleatoria").setStyle(ButtonStyle.Secondary)
    )];

    async function updatePanel(session) {
      if (session.panel) await session.panel.edit({ embeds: [musicEmbed(session)], components: controls(session) }).catch((error) => console.error("[music] panel edit failed:", error));
    }

    function stopSession(guildId) {
      const session = sessions.get(guildId);
      if (!session) return false;
      sessions.delete(guildId);
      session.transitioning = true;
      session.player.stop(true);
      if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) session.connection.destroy();
      if (session.panel) {
        const row = new ActionRowBuilder().addComponents(...controls(session)[0].components.map((button) => ButtonBuilder.from(button).setDisabled(true)));
        session.panel.edit({ embeds: [musicEmbed(session)], components: [row] }).catch(() => {});
      }
      return true;
    }

    async function searchTracks(query, requesterId) {
      const results = await play.search(query, { limit: 5, source: { youtube: "video" } });
      const tracks = results.filter((item) => item?.url && item?.title && item.type !== "playlist")
        .slice(0, 5)
        .map((item) => ({ title: item.title, url: item.url, duration: item.durationRaw || "Duración desconocida", requesterId }));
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
      const connection = joinVoiceChannel({
        channelId: voiceChannel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true, selfMute: false, group: `music-${guild.id}`
      });
      const player = createAudioPlayer();
      connection.subscribe(player);
      session = {
        guildId: guild.id, channelId: voiceChannel.id, connection, player, textChannel,
        queue: [], history: [], current: null, pool: [], panel: null, transitioning: false
      };
      sessions.set(guild.id, session);
      connection.on("error", (error) => console.error(`[music:${guild.id}] voice connection error:`, error));
      connection.on("stateChange", (before, after) => console.log(`[music:${guild.id}] voice ${before.status} -> ${after.status}`));
      player.on("error", (error) => {
        console.error(`[music:${guild.id}] audio player error:`, error);
        if (!session.transitioning) void advance(session);
      });
      player.on("stateChange", (before, after) => {
        if (before.status === AudioPlayerStatus.Playing && after.status === AudioPlayerStatus.Idle && !session.transitioning) void advance(session);
      });
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 25_000);
      } catch (error) {
        console.error(`[music:${guild.id}] voice handshake failed:`, error);
        stopSession(guild.id);
        throw new Error("No se pudo conectar al canal de voz. Revisa permisos y que el hosting permita UDP saliente.");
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
        // Request a Discord-compatible stream; play-dl returns both the stream and its input type.
        const source = await play.stream(track.url, { discordPlayerCompatibility: true });
        const resource = createAudioResource(source.stream, { inputType: source.type, inlineVolume: true });
        if (resource.volume) resource.volume.setVolume(0.7);
        session.player.play(resource);
        await entersState(session.player, AudioPlayerStatus.Playing, 25_000);
        session.transitioning = false;
        await updatePanel(session);
        console.log(`[music:${session.guildId}] playing ${track.title} (${track.url})`);
      } catch (error) {
        session.transitioning = false;
        console.error(`[music:${session.guildId}] playback failed for ${track.url}:`, error);
        await session.textChannel.send({ embeds: [new EmbedBuilder().setColor(0xed4245).setDescription(`No se pudo reproducir **${track.title}**: ${error.message || "error de stream"}`)] }).catch(() => {});
        await advance(session);
      }
    }

    async function advance(session) {
      if (sessions.get(session.guildId) !== session || session.transitioning) return;
      const next = session.queue.shift();
      if (!next) {
        session.current = null;
        await updatePanel(session);
        return;
      }
      if (session.current) session.history.push(session.current);
      await playTrack(session, next);
    }

    async function useSelectedTrack(choice, track, interaction) {
      const session = await openSession(choice.guild, choice.voiceChannel, choice.textChannel);
      session.pool = choice.tracks;
      if (session.current) {
        session.queue.push(track);
        await choice.message.edit({ content: `Añadí **${track.title}** a la cola.`, embeds: [], components: [] });
        await interaction.followUp({ content: `Añadí **${track.title}** a la cola.`, ephemeral: true }).catch(() => {});
        return;
      }
      session.queue.push(...choice.tracks.filter((candidate) => candidate.url !== track.url));
      session.panel = choice.message;
      // Do not call interaction.editReply after this: the select interaction controls the
      // same message and that would immediately remove these player buttons.
      await session.panel.edit({ content: "", embeds: [musicEmbed(session)], components: controls(session) });
      await interaction.followUp({ content: `Conectado a **${choice.voiceChannel.name}**; reproduciendo **${track.title}**.`, ephemeral: true }).catch(() => {});
      await playTrack(session, track);
    }

    async function showChoices({ guild, voiceChannel, textChannel, requesterId, tracks, message, interaction }) {
      const key = crypto.randomUUID().slice(0, 12);
      const select = new StringSelectMenuBuilder().setCustomId(`music:choose:${key}`)
        .setPlaceholder("Elige la canción que quieres escuchar")
        .addOptions(tracks.map((track, index) => ({
          label: track.title.slice(0, 95),
          description: `Duración: ${track.duration}`.slice(0, 100),
          value: String(index)
        })));
      const embed = new EmbedBuilder().setColor(color).setTitle("Resultados de búsqueda")
        .setDescription(tracks.map((track, index) => `**${index + 1}.** [${track.title}](${track.url}) — ${track.duration}`).join("\n"))
        .setFooter({ text: "Selecciona una canción. Solo quien hizo la búsqueda puede elegir." });
      const payload = { content: "", embeds: [embed], components: [new ActionRowBuilder().addComponents(select)] };
      const choiceMessage = interaction ? await interaction.editReply(payload) : await message.edit(payload);
      pendingChoices.set(key, { guild, voiceChannel, textChannel, requesterId, tracks, message: choiceMessage, expiresAt: Date.now() + 60_000 });
      const timeout = setTimeout(() => pendingChoices.delete(key), 60_000);
      timeout.unref?.();
      return choiceMessage;
    }

    this.on("interactionCreate", async (interaction) => {
      try {
        if (interaction.isChatInputCommand() && interaction.commandName === "cancion") {
          const member = await interaction.guild.members.fetch(interaction.user.id);
          const voiceChannel = member.voice.channel;
          if (!voiceChannel) return interaction.reply({ content: "Únete primero a un canal de voz para pedir música.", ephemeral: true });
          // Public response: after selecting, the same message becomes the player panel.
          await interaction.deferReply();
          const query = interaction.options.getString("cancion", true).trim();
          const tracks = await searchTracks(query, interaction.user.id);
          return showChoices({ guild: interaction.guild, voiceChannel, textChannel: interaction.channel, requesterId: interaction.user.id, tracks, interaction });
        }

        if (interaction.isChatInputCommand() && interaction.commandName === "stop") {
          const stopped = stopSession(interaction.guildId);
          return interaction.reply({ content: stopped ? "⏹️ Música detenida; salí del canal de voz." : "No hay música activa.", ephemeral: true });
        }

        if (interaction.isStringSelectMenu() && interaction.customId.startsWith("music:choose:")) {
          const key = interaction.customId.slice("music:choose:".length);
          const choice = pendingChoices.get(key);
          if (!choice || choice.expiresAt < Date.now()) {
            pendingChoices.delete(key);
            return interaction.reply({ content: "Esta búsqueda expiró. Vuelve a pedir la canción.", ephemeral: true });
          }
          if (interaction.user.id !== choice.requesterId) return interaction.reply({ content: "Solo quien inició la búsqueda puede seleccionar una canción.", ephemeral: true });
          const track = choice.tracks[Number(interaction.values[0])];
          if (!track) return interaction.reply({ content: "Esa opción ya no está disponible.", ephemeral: true });
          pendingChoices.delete(key);
          await interaction.deferUpdate();
          try {
            await useSelectedTrack(choice, track, interaction);
          } catch (error) {
            console.error("Could not start selected track:", error);
            await choice.message.edit({ content: `No se pudo iniciar: ${error.message}`, embeds: [], components: [] }).catch(() => {});
            await interaction.followUp({ content: error.message || "No se pudo iniciar la reproducción.", ephemeral: true }).catch(() => {});
          }
          return;
        }

        if (!interaction.isButton() || !interaction.customId.startsWith("music:")) return;
        const [, action, guildId] = interaction.customId.split(":");
        const session = sessions.get(guildId);
        if (!session) return interaction.reply({ content: "La sesión de música terminó.", ephemeral: true });
        if (interaction.guildId !== guildId) return interaction.reply({ content: "Este control pertenece a otro servidor.", ephemeral: true });
        if (action === "pause") return interaction.reply({ content: session.player.pause() ? "⏸️ Pausada." : "No hay audio reproduciéndose.", ephemeral: true });
        if (action === "resume") return interaction.reply({ content: session.player.unpause() ? "▶️ Reanudada." : "La música no estaba pausada.", ephemeral: true });
        if (action === "previous") {
          const previous = session.history.pop();
          if (!previous) return interaction.reply({ content: "No hay canción anterior.", ephemeral: true });
          if (session.current) session.queue.unshift(session.current);
          session.transitioning = true;
          session.player.stop(true);
          await interaction.reply({ content: "⏮️ Volviendo a la canción anterior.", ephemeral: true });
          return playTrack(session, previous);
        }
        if (action === "random") {
          const candidates = session.pool.filter((track) => track.url !== session.current?.url);
          if (!candidates.length) return interaction.reply({ content: "No hay otro resultado para elegir.", ephemeral: true });
          const random = candidates[Math.floor(Math.random() * candidates.length)];
          if (session.current) session.history.push(session.current);
          session.transitioning = true;
          session.player.stop(true);
          await interaction.reply({ content: "🔀 Cambiando canción.", ephemeral: true });
          return playTrack(session, random);
        }
      } catch (error) {
        console.error("Music interaction error:", error);
        if (interaction.deferred || interaction.replied) await interaction.followUp({ content: error.message || "Error al procesar música.", ephemeral: true }).catch(() => {});
        else await interaction.reply({ content: error.message || "Error al procesar música.", ephemeral: true }).catch(() => {});
      }
    });

    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot) return;
      const match = message.content.trim().match(/^([.! ,])\s*(.+)$/s);
      if (!match) return;
      const query = match[2].trim();
      if (!query) return;
      const firstWord = query.split(/\s+/)[0].toLowerCase();
      if (match[1] === "!" && ["ban", "kick", "lock", "unlock", "purge", "serverinfo", "sorteo", "stop"].includes(firstWord)) return;
      const member = await message.guild.members.fetch(message.author.id).catch(() => null);
      if (!member?.voice.channel) return message.reply("Únete primero a un canal de voz para pedir música.");
      const searchingMessage = await message.reply("🔎 Buscando canciones...").catch(() => null);
      if (!searchingMessage) return;
      try {
        const tracks = await searchTracks(query, message.author.id);
        await showChoices({ guild: message.guild, voiceChannel: member.voice.channel, textChannel: message.channel, requesterId: message.author.id, tracks, message: searchingMessage });
      } catch (error) {
        console.error("Prefix music search error:", error);
        await searchingMessage.edit(`No pude buscar la canción: ${error.message}`).catch(() => {});
      }
    });
  }
  return originalLogin.apply(this, args);
};
