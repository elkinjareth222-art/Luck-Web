const { Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, PermissionFlagsBits } = require("discord.js");
const {
  AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState,
  joinVoiceChannel, VoiceConnectionStatus
} = require("@discordjs/voice");
const play = require("play-dl");

const originalLogin = Client.prototype.login;
Client.prototype.login = function musicLogin(...args) {
  if (!this.__musicHandlersInstalled) {
    this.__musicHandlersInstalled = true;
    const sessions = new Map();
    const color = 0x5865f2;

    const musicEmbed = (session) => new EmbedBuilder()
      .setColor(color)
      .setTitle("🎵 Reproduciendo música")
      .setDescription(session.current
        ? `**[${session.current.title}](${session.current.url})**\nDuración: **${session.current.duration || "Desconocida"}**\nSolicitada por: <@${session.current.requesterId}>\nCanal: <#${session.channelId}>`
        : "No hay ninguna canción reproduciéndose.")
      .setTimestamp();

    const controls = (session) => [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`music:previous:${session.guildId}`).setEmoji("⏭️").setStyle(ButtonStyle.Secondary).setLabel("Anterior"),
      new ButtonBuilder().setCustomId(`music:pause:${session.guildId}`).setEmoji("▶️").setStyle(ButtonStyle.Secondary).setLabel("Pausar"),
      new ButtonBuilder().setCustomId(`music:resume:${session.guildId}`).setEmoji("⏸️").setStyle(ButtonStyle.Secondary).setLabel("Continuar"),
      new ButtonBuilder().setCustomId(`music:random:${session.guildId}`).setEmoji("⏮️").setStyle(ButtonStyle.Secondary).setLabel("Aleatoria")
    )];

    const updatePanel = async (session) => {
      if (!session.panel) return;
      await session.panel.edit({ embeds: [musicEmbed(session)], components: controls(session) }).catch((error) => console.error("No se pudo actualizar panel de música:", error));
    };

    const destroySession = (guildId) => {
      const session = sessions.get(guildId);
      if (!session) return false;
      sessions.delete(guildId);
      session.transitioning = true;
      session.player.stop(true);
      if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) session.connection.destroy();
      if (session.panel) {
        const disabled = controls(session).map((row) => {
          const newRow = ActionRowBuilder.from(row);
          newRow.components = newRow.components.map((component) => ButtonBuilder.from(component).setDisabled(true));
          return newRow;
        });
        session.panel.edit({ embeds: [musicEmbed(session)], components: disabled }).catch(() => {});
      }
      return true;
    };

    const findTrack = async (query, requesterId) => {
      const results = await play.search(query, { limit: 8 });
      const tracks = results.filter((item) => item?.url && item?.title && item.type !== "playlist")
        .map((item) => ({
          title: item.title,
          url: item.url,
          duration: item.durationRaw || "Desconocida",
          requesterId
        }));
      if (!tracks.length) throw new Error("No encontré canciones con esa búsqueda.");
      return tracks;
    };

    const playTrack = async (session, track) => {
      if (sessions.get(session.guildId) !== session) return;
      session.transitioning = true;
      session.current = track;
      updatePanel(session);
      try {
        await entersState(session.connection, VoiceConnectionStatus.Ready, 25_000);
        const result = await play.stream(track.url);
        const resource = createAudioResource(result.stream, { inputType: result.type, inlineVolume: true });
        resource.volume?.setVolume(0.75);
        session.player.play(resource);
        await entersState(session.player, AudioPlayerStatus.Playing, 20_000);
        session.transitioning = false;
        await updatePanel(session);
      } catch (error) {
        session.transitioning = false;
        console.error("No se pudo reproducir la canción:", error);
        await session.textChannel.send({ embeds: [new EmbedBuilder().setColor(0xed4245).setDescription(`No se pudo reproducir **${track.title}**.`)] }).catch(() => {});
        playNext(session);
      }
    };

    const playNext = (session) => {
      if (sessions.get(session.guildId) !== session || session.transitioning) return;
      const next = session.queue.shift();
      if (!next) {
        session.current = null;
        updatePanel(session);
        return;
      }
      if (session.current) session.history.push(session.current);
      playTrack(session, next);
    };

    const startSession = async (guild, voiceChannel, textChannel) => {
      let session = sessions.get(guild.id);
      if (session && session.channelId !== voiceChannel.id) {
        destroySession(guild.id);
        session = null;
      }
      if (!session) {
        const botMember = await guild.members.fetchMe();
        const perms = voiceChannel.permissionsFor(botMember);
        if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
          throw new Error("El bot necesita Ver canal, Conectar y Hablar en el canal de voz.");
        }
        const connection = joinVoiceChannel({
          channelId: voiceChannel.id,
          guildId: guild.id,
          adapterCreator: guild.voiceAdapterCreator,
          selfDeaf: true,
          selfMute: false,
          group: `music-${guild.id}`
        });
        const player = createAudioPlayer();
        connection.subscribe(player);
        session = {
          guildId: guild.id, channelId: voiceChannel.id, connection, player,
          queue: [], history: [], current: null, pool: [], panel: null,
          textChannel, transitioning: false
        };
        sessions.set(guild.id, session);
        connection.on("error", (error) => console.error(`[music:${guild.id}] voice error:`, error));
        player.on("error", (error) => {
          console.error(`[music:${guild.id}] player error:`, error);
          if (!session.transitioning) playNext(session);
        });
        player.on("stateChange", (oldState, newState) => {
          if (oldState.status === AudioPlayerStatus.Playing && newState.status === AudioPlayerStatus.Idle && !session.transitioning) {
            playNext(session);
          }
        });
        await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
      } else {
        session.textChannel = textChannel;
      }
      return session;
    };

    this.on("interactionCreate", async (interaction) => {
      try {
        if (interaction.isChatInputCommand() && interaction.commandName === "cancion") {
          if (!interaction.inGuild()) return interaction.reply({ content: "Este comando solo funciona en un servidor.", ephemeral: true });
          const query = interaction.options.getString("cancion", true).trim();
          const member = await interaction.guild.members.fetch(interaction.user.id);
          const voiceChannel = member.voice.channel;
          if (!voiceChannel) return interaction.reply({ content: "Únete primero a un canal de voz para poner música.", ephemeral: true });
          await interaction.deferReply();
          const tracks = await findTrack(query, interaction.user.id);
          const session = await startSession(interaction.guild, voiceChannel, interaction.channel);
          session.pool = tracks;
          if (session.current) {
            session.queue.push(tracks[0]);
            await interaction.editReply({ embeds: [new EmbedBuilder().setColor(color).setDescription(`Añadí **${tracks[0].title}** a la cola.`)] });
            return;
          }
          session.queue.push(...tracks.slice(1));
          session.current = tracks[0];
          session.panel = await interaction.editReply({ embeds: [musicEmbed(session)], components: controls(session) });
          await playTrack(session, tracks[0]);
          return;
        }

        if (interaction.isChatInputCommand() && interaction.commandName === "stop") {
          const stopped = destroySession(interaction.guildId);
          return interaction.reply({ embeds: [new EmbedBuilder().setColor(color).setDescription(stopped ? "⏹️ Música detenida; salí del canal de voz." : "No hay música activa.")], ephemeral: true });
        }

        if (!interaction.isButton() || !interaction.customId.startsWith("music:")) return;
        const [, action, guildId] = interaction.customId.split(":");
        const session = sessions.get(guildId);
        if (!session) return interaction.reply({ content: "La sesión de música ya terminó.", ephemeral: true });
        if (interaction.guildId !== guildId) return interaction.reply({ content: "Este control pertenece a otro servidor.", ephemeral: true });

        if (action === "pause") {
          if (!session.player.pause()) return interaction.reply({ content: "No se está reproduciendo audio.", ephemeral: true });
          return interaction.reply({ content: "⏸️ Música pausada.", ephemeral: true });
        }
        if (action === "resume") {
          if (!session.player.unpause()) return interaction.reply({ content: "La música no está pausada.", ephemeral: true });
          return interaction.reply({ content: "▶️ Música reanudada.", ephemeral: true });
        }
        if (action === "previous") {
          const previous = session.history.pop();
          if (!previous) return interaction.reply({ content: "No hay una canción anterior.", ephemeral: true });
          if (session.current) session.queue.unshift(session.current);
          session.transitioning = true;
          session.player.stop(true);
          session.transitioning = false;
          await interaction.reply({ content: "⏮️ Volviendo a la canción anterior.", ephemeral: true });
          return playTrack(session, previous);
        }
        if (action === "random") {
          const candidates = session.pool.filter((track) => track.url !== session.current?.url);
          if (!candidates.length) return interaction.reply({ content: "No tengo otra canción encontrada para elegir.", ephemeral: true });
          const random = candidates[Math.floor(Math.random() * candidates.length)];
          if (session.current) session.history.push(session.current);
          session.transitioning = true;
          session.player.stop(true);
          session.transitioning = false;
          await interaction.reply({ content: "🔀 Cambiando a otra canción aleatoria.", ephemeral: true });
          return playTrack(session, random);
        }
      } catch (error) {
        console.error("Music command error:", error);
        const response = { content: error.message || "No se pudo completar la operación de música.", ephemeral: true };
        if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => {});
        else await interaction.reply(response).catch(() => {});
      }
    });

    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot) return;
      const match = message.content.trim().match(/^([.!])\s*(.+)$/s);
      if (!match) return;
      const query = match[2].trim();
      if (!query) return;
      const firstWord = query.split(/\s+/)[0].toLowerCase();
      // Do not steal established prefix commands such as !ban, !kick, !lock, or !purge.
      if (match[1] === "!" && ["ban", "kick", "lock", "unlock", "purge", "serverinfo"].includes(firstWord)) return;
      try {
        const member = await message.guild.members.fetch(message.author.id);
        if (!member.voice.channel) return message.reply("Únete primero a un canal de voz para poner música.");
        const tracks = await findTrack(query, message.author.id);
        const session = await startSession(message.guild, member.voice.channel, message.channel);
        session.pool = tracks;
        if (session.current) {
          session.queue.push(tracks[0]);
          return message.reply(`Añadí **${tracks[0].title}** a la cola.`);
        }
        session.queue.push(...tracks.slice(1));
        session.current = tracks[0];
        session.panel = await message.channel.send({ embeds: [musicEmbed(session)], components: controls(session) });
        await playTrack(session, tracks[0]);
      } catch (error) {
        console.error("Prefix music error:", error);
        await message.reply(`No pude reproducir la canción: ${error.message}`).catch(() => {});
      }
    });
  }
  return originalLogin.apply(this, args);
};
