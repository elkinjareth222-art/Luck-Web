const { Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, PermissionFlagsBits } = require("discord.js");
const { AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel, VoiceConnectionStatus } = require("@discordjs/voice");
const play = require("play-dl");
const crypto = require("node:crypto");

// Register music functionality on the existing Discord client without interfering
// with the main command and giveaway handlers.
const originalLogin = Client.prototype.login;
Client.prototype.login = function musicLogin(...args) {
  if (!this.__musicHandlersInstalled) {
    this.__musicHandlersInstalled = true;
    const sessions = new Map();
    const pending = new Map();
    const blue = 0x5865f2;

    const playerButtons = (s) => [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`music:previous:${s.guildId}`).setEmoji("⏮️").setLabel("Anterior").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:pause:${s.guildId}`).setEmoji("⏸️").setLabel("Pausar").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:resume:${s.guildId}`).setEmoji("▶️").setLabel("Continuar").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`music:random:${s.guildId}`).setEmoji("🔀").setLabel("Aleatoria").setStyle(ButtonStyle.Secondary)
    )];
    const playerEmbed = (s) => new EmbedBuilder().setColor(blue).setTitle("🎵 Reproductor")
      .setDescription(s.current
        ? `**[${s.current.title}](${s.current.url})**\nDuración: **${s.current.duration}**\nSolicitada por: <@${s.current.requesterId}>\nCanal: <#${s.channelId}>`
        : "No se está reproduciendo ninguna canción.")
      .setTimestamp();
    const updatePanel = async (s) => {
      if (s.panel) await s.panel.edit({ embeds: [playerEmbed(s)], components: playerButtons(s) }).catch((e) => console.error("[music] no se pudo actualizar el panel:", e));
    };
    const closeSession = (guildId) => {
      const s = sessions.get(guildId);
      if (!s) return false;
      sessions.delete(guildId);
      s.transitioning = true;
      s.player.stop(true);
      if (s.connection.state.status !== VoiceConnectionStatus.Destroyed) s.connection.destroy();
      if (s.panel) {
        const row = new ActionRowBuilder().addComponents(...playerButtons(s)[0].components.map((b) => ButtonBuilder.from(b).setDisabled(true)));
        s.panel.edit({ embeds: [playerEmbed(s)], components: [row] }).catch(() => {});
      }
      return true;
    };

    async function searchTracks(query, requesterId) {
      const videos = await play.search(query, { limit: 5, source: { youtube: "video" } });
      const tracks = videos.filter((v) => v?.url && v?.title && v.type !== "playlist").slice(0, 5).map((v) => ({
        title: v.title, url: v.url, duration: v.durationRaw || "Desconocida", requesterId
      }));
      if (!tracks.length) throw new Error("No encontré canciones con esa búsqueda.");
      return tracks;
    }

    async function connect(guild, channel, textChannel) {
      const old = sessions.get(guild.id);
      if (old && old.channelId !== channel.id) closeSession(guild.id);
      else if (old) { old.textChannel = textChannel; return old; }

      const botMember = await guild.members.fetchMe();
      const perms = channel.permissionsFor(botMember);
      if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
        throw new Error("El bot necesita Ver canal, Conectar y Hablar en ese canal de voz.");
      }
      const connection = joinVoiceChannel({
        channelId: channel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true, selfMute: false, group: `music-${guild.id}`
      });
      const audioPlayer = createAudioPlayer();
      connection.subscribe(audioPlayer);
      const s = { guildId: guild.id, channelId: channel.id, connection, player: audioPlayer, textChannel, current: null, queue: [], history: [], candidates: [], panel: null, transitioning: false };
      sessions.set(guild.id, s);
      connection.on("error", (e) => console.error(`[music:${guild.id}] voice connection error:`, e));
      connection.on("stateChange", (a, b) => console.log(`[music:${guild.id}] voice ${a.status} -> ${b.status}`));
      audioPlayer.on("error", (e) => {
        console.error(`[music:${guild.id}] audio player error:`, e);
        if (!s.transitioning) void nextTrack(s);
      });
      audioPlayer.on("stateChange", (a, b) => {
        console.log(`[music:${guild.id}] player ${a.status} -> ${b.status}`);
        if (a.status === AudioPlayerStatus.Playing && b.status === AudioPlayerStatus.Idle && !s.transitioning) void nextTrack(s);
      });
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 25_000);
      } catch (e) {
        console.error(`[music:${guild.id}] voice handshake failed:`, e);
        closeSession(guild.id);
        throw new Error("No se estableció conexión de voz. Comprueba permisos del canal y UDP saliente del hosting.");
      }
      return s;
    }

    async function startTrack(s, track) {
      if (sessions.get(s.guildId) !== s) return;
      s.transitioning = true;
      s.current = track;
      await updatePanel(s);
      try {
        await entersState(s.connection, VoiceConnectionStatus.Ready, 20_000);
        // play-dl supplies the stream format; use it directly. Avoid inlineVolume/FFmpeg
        // transcoding because YouTube's returned stream is already Discord-compatible.
        const source = await play.stream(track.url);
        const resource = createAudioResource(source.stream, { inputType: source.type });
        s.player.play(resource);
        await entersState(s.player, AudioPlayerStatus.Playing, 25_000);
        s.transitioning = false;
        await updatePanel(s);
        console.log(`[music:${s.guildId}] Now playing: ${track.title} (${source.type})`);
      } catch (e) {
        s.transitioning = false;
        console.error(`[music:${s.guildId}] playback failed:`, e);
        await s.textChannel.send({ embeds: [new EmbedBuilder().setColor(0xed4245).setDescription(`Falló **${track.title}**: ${e.message || "error de stream"}`)] }).catch(() => {});
        await nextTrack(s);
      }
    }

    async function nextTrack(s) {
      if (sessions.get(s.guildId) !== s || s.transitioning) return;
      const next = s.queue.shift();
      if (!next) { s.current = null; await updatePanel(s); return; }
      if (s.current) s.history.push(s.current);
      await startTrack(s, next);
    }

    async function chooseTrack(choice, track, selectInteraction) {
      // Connection happens only after the user picks a result, and uses the voice
      // channel captured from the requester at search time.
      const s = await connect(choice.guild, choice.voiceChannel, choice.textChannel);
      s.candidates = choice.tracks;
      if (s.current) {
        s.queue.push(track);
        await choice.message.edit({ content: `Añadida a la cola: **${track.title}**`, embeds: [], components: [] });
        await selectInteraction.followUp({ content: `Añadida a la cola: **${track.title}**`, ephemeral: true }).catch(() => {});
        return;
      }
      s.queue.push(...choice.tracks.filter((candidate) => candidate.url !== track.url));
      s.panel = choice.message;
      await s.panel.edit({ content: "", embeds: [playerEmbed(s)], components: playerButtons(s) });
      await selectInteraction.followUp({ content: `Conectado a <#${s.channelId}>. Reproduciendo **${track.title}**.`, ephemeral: true }).catch(() => {});
      await startTrack(s, track);
    }

    async function showSearch({ guild, channel, textChannel, requesterId, tracks, interaction, message }) {
      const id = crypto.randomUUID().slice(0, 12);
      const selector = new StringSelectMenuBuilder().setCustomId(`music:choose:${id}`).setPlaceholder("Selecciona la canción")
        .addOptions(tracks.map((t, i) => ({ label: t.title.slice(0, 95), description: `Duración: ${t.duration}`.slice(0, 100), value: String(i) })));
      const embed = new EmbedBuilder().setColor(blue).setTitle("Resultados de búsqueda")
        .setDescription(tracks.map((t, i) => `**${i + 1}.** [${t.title}](${t.url}) — ${t.duration}`).join("\n"))
        .setFooter({ text: "Solo quien inició la búsqueda puede seleccionar." });
      const payload = { content: "", embeds: [embed], components: [new ActionRowBuilder().addComponents(selector)] };
      const posted = interaction ? await interaction.editReply(payload) : await message.edit(payload);
      pending.set(id, { guild, voiceChannel: channel, textChannel, requesterId, tracks, message: posted, expiresAt: Date.now() + 60_000 });
      const timeout = setTimeout(() => pending.delete(id), 60_000);
      timeout.unref?.();
    }

    this.on("interactionCreate", async (i) => {
      try {
        if (i.isChatInputCommand() && i.commandName === "cancion") {
          const member = await i.guild.members.fetch(i.user.id);
          if (!member.voice.channel) return i.reply({ content: "Únete primero a un canal de voz.", ephemeral: true });
          await i.deferReply();
          const tracks = await searchTracks(i.options.getString("cancion", true).trim(), i.user.id);
          return showSearch({ guild: i.guild, channel: member.voice.channel, textChannel: i.channel, requesterId: i.user.id, tracks, interaction: i });
        }
        if (i.isChatInputCommand() && i.commandName === "stop") {
          return i.reply({ content: closeSession(i.guildId) ? "⏹️ Música detenida; desconecté del canal de voz." : "No hay música activa.", ephemeral: true });
        }
        if (i.isStringSelectMenu() && i.customId.startsWith("music:choose:")) {
          const id = i.customId.slice("music:choose:".length);
          const choice = pending.get(id);
          if (!choice || choice.expiresAt < Date.now()) { pending.delete(id); return i.reply({ content: "La búsqueda expiró. Pide la canción otra vez.", ephemeral: true }); }
          if (i.user.id !== choice.requesterId) return i.reply({ content: "Solo quien buscó puede elegir la canción.", ephemeral: true });
          const track = choice.tracks[Number(i.values[0])];
          if (!track) return i.reply({ content: "Opción inválida.", ephemeral: true });
          pending.delete(id);
          await i.deferUpdate();
          try { await chooseTrack(choice, track, i); }
          catch (e) {
            console.error("[music] could not start selected track:", e);
            await choice.message.edit({ content: `No se pudo iniciar: ${e.message}`, embeds: [], components: [] }).catch(() => {});
            await i.followUp({ content: e.message, ephemeral: true }).catch(() => {});
          }
          return;
        }
        if (!i.isButton() || !i.customId.startsWith("music:")) return;
        const [, action, guildId] = i.customId.split(":");
        const s = sessions.get(guildId);
        if (!s || i.guildId !== guildId) return i.reply({ content: "La sesión de música ya terminó.", ephemeral: true });
        if (action === "pause") return i.reply({ content: s.player.pause() ? "⏸️ Pausada." : "No hay audio reproduciéndose.", ephemeral: true });
        if (action === "resume") return i.reply({ content: s.player.unpause() ? "▶️ Reanudada." : "No estaba pausada.", ephemeral: true });
        if (action === "previous") {
          const previous = s.history.pop();
          if (!previous) return i.reply({ content: "No hay canción anterior.", ephemeral: true });
          if (s.current) s.queue.unshift(s.current);
          s.transitioning = true; s.player.stop(true);
          await i.reply({ content: "⏮️ Volviendo a la anterior.", ephemeral: true });
          return startTrack(s, previous);
        }
        if (action === "random") {
          const options = s.candidates.filter((t) => t.url !== s.current?.url);
          if (!options.length) return i.reply({ content: "No hay otras canciones en los resultados.", ephemeral: true });
          const track = options[Math.floor(Math.random() * options.length)];
          if (s.current) s.history.push(s.current);
          s.transitioning = true; s.player.stop(true);
          await i.reply({ content: "🔀 Cambiando canción.", ephemeral: true });
          return startTrack(s, track);
        }
      } catch (e) {
        console.error("[music] interaction error:", e);
        if (i.deferred || i.replied) await i.followUp({ content: e.message || "Error de música.", ephemeral: true }).catch(() => {});
        else await i.reply({ content: e.message || "Error de música.", ephemeral: true }).catch(() => {});
      }
    });

    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot) return;
      const match = message.content.trim().match(/^([.! ,])\s*(.+)$/s);
      if (!match) return;
      const query = match[2].trim();
      if (!query) return;
      if (match[1] === "!" && ["ban", "kick", "lock", "unlock", "purge", "serverinfo", "sorteo", "stop"].includes(query.split(/\s+/)[0].toLowerCase())) return;
      const member = await message.guild.members.fetch(message.author.id).catch(() => null);
      if (!member?.voice.channel) return message.reply("Únete primero a un canal de voz para pedir música.");
      const searching = await message.reply("🔎 Buscando canciones…").catch(() => null);
      if (!searching) return;
      try {
        const tracks = await searchTracks(query, message.author.id);
        await showSearch({ guild: message.guild, channel: member.voice.channel, textChannel: message.channel, requesterId: message.author.id, tracks, message: searching });
      } catch (e) {
        console.error("[music] prefix search failed:", e);
        await searching.edit(`No pude buscar: ${e.message}`).catch(() => {});
      }
    });
  }
  return originalLogin.apply(this, args);
};
