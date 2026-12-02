const { Client } = require("discord.js");

const originalLogin = Client.prototype.login;
const histories = new Map();
const MAX_HISTORY_MESSAGES = 12;
const PROFANITY_REPLY = "Oye.... No digas eso, eso no es bueno 😟";

// Local-only language filter: no external AI/API calls are used by this preload.
function normalizeText(text) {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[4@]/g, "a").replace(/3/g, "e").replace(/[1!|]/g, "i")
    .replace(/0/g, "o").replace(/[5$]/g, "s").replace(/7/g, "t");
}
const PROFANITY_WORDS = [
  "puta", "puto", "putas", "putos", "putita", "putito", "putazo",
  "mierda", "mierdas", "cabrón", "cabron", "cabrona", "cabrones",
  "pendejo", "pendeja", "pendejos", "pendejas", "idiota", "idiotas",
  "verga", "vergas", "chingar", "chingada", "chingado", "chingas", "chingues",
  "pinche", "culero", "culera", "mamón", "mamon", "coño", "imbécil", "imbecil",
  "fuck", "fucking", "shit", "bitch", "asshole", "bastard"
].map(normalizeText);
const PROFANITY_PATTERNS = PROFANITY_WORDS.map((word) => {
  const spaced = [...word].map((letter) => `${letter}[\\W_]*`).join("");
  return new RegExp(`(?:^|[^a-z])${spaced}(?:$|[^a-z])`, "i");
});
function containsProfanity(text) {
  const normalized = normalizeText(text);
  return PROFANITY_PATTERNS.some((pattern) => pattern.test(normalized));
}

async function repliedToBot(message, botId) {
  if (!message.reference?.messageId) return false;
  const referenced = message.channel.messages.cache.get(message.reference.messageId)
    || await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
  return referenced?.author?.id === botId;
}

function localReply(message, input) {
  const text = normalizeText(input).replace(/[^\p{L}\p{N}\s?¿!¡.,'-]/gu, " ").replace(/\s+/g, " ").trim();
  const historyKey = `${message.guildId}:${message.channelId}:${message.author.id}`;
  const previous = histories.get(historyKey) || [];
  const remember = (answer) => {
    histories.set(historyKey, [...previous, { user: input.slice(0, 300), assistant: answer }].slice(-6));
    return answer;
  };

  if (/^(hola|holi|hey|hello|buenas|buenos dias|buenas tardes|buenas noches|que onda|que tal)(\b|\s|[!?.,])/.test(text)) {
    const greetings = [
      `¡Hola, ${message.member?.displayName || message.author.username}! 😊 ¿Cómo va todo?`,
      "¡Holaaa! ✨ Qué gusto leerte, ¿qué cuentas?",
      "¡Buenas! 😄 Aquí Luck, listo para platicar. ¿Cómo estás?"
    ];
    return remember(greetings[Math.floor(Math.random() * greetings.length)]);
  }
  if (/\b(gracias|muchas gracias|te agradezco|thx|thanks)\b/.test(text)) {
    return remember(["¡De nada! 😊 Para eso estoy.", "¡Con gusto! 💛", "No hay de qué 😄 ¿Te ayudo con algo más?"][Math.floor(Math.random() * 3)]);
  }
  if (/\b(como estas|como te va|que tal estas|todo bien contigo)\b/.test(text)) {
    return remember("¡Todo bien por aquí, gracias por preguntar! 😊 ¿Y tú cómo estás?");
  }
  if (/\b(quien eres|como te llamas|tu nombre|eres un bot|que eres)\b/.test(text)) {
    return remember("Soy Luck, el bot del servidor 🤖 Me gusta ayudar y conversar. ¿Qué te gustaría hacer?");
  }
  if (/\b(ayuda|que puedes hacer|que sabes hacer|comandos|commandos)\b/.test(text)) {
    return remember("Puedo platicar contigo y ayudarte con preguntas sencillas 😊 También puedo orientar sobre los comandos del servidor; si buscas uno en particular, dime cuál.");
  }
  if (/\b(chiste|cuentame algo gracioso|hazme reir)\b/.test(text)) {
    return remember(["¿Qué hace una abeja en el gimnasio? ¡Zum-ba! 🐝😄", "¿Qué le dijo un techo a otro? Techo de menos 😄", "¿Cuál es el café más peligroso? ¡El ex-preso! ☕😂"][Math.floor(Math.random() * 3)]);
  }
  if (/\b(te quiero|te amo|eres genial|me caes bien|eres buena onda)\b/.test(text)) {
    return remember("Awww, ¡tú también me caes muy bien! 🥹💛 Gracias por ser tan amable.");
  }
  if (/\b(adios|hasta luego|nos vemos|bye|me voy)\b/.test(text)) {
    return remember("¡Nos vemos! Cuídate mucho 👋😊 Aquí estaré si necesitas algo.");
  }
  if (/\b(clima|tiempo|temperatura|va a llover)\b/.test(text)) {
    return remember("No tengo acceso al clima en tiempo real 😅 Revisa una app del clima y, si quieres, te ayudo a interpretar el pronóstico.");
  }
  if (/\b(hora|que hora es)\b/.test(text)) {
    return remember(`En este momento son las ${new Intl.DateTimeFormat("es", { hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(new Date())}. Ojo: la hora que veo está en UTC 🕒`);
  }
  if (/\b(que dia es|fecha de hoy|que fecha es hoy)\b/.test(text)) {
    return remember(`Hoy es ${new Intl.DateTimeFormat("es", { dateStyle: "full", timeZone: "UTC" }).format(new Date())} (UTC) 📅`);
  }
  if (/\b(estas triste|estas feliz|como te sientes|te sientes)\b/.test(text)) {
    return remember("No tengo sentimientos como una persona, pero me gusta acompañarte y hacerte el día un poquito mejor 😊 ¿Cómo te sientes tú?");
  }
  if (/\b(si|no|ok|okay|va|dale|entiendo|jaja|jeje|xd)\b/.test(text) && text.length < 45) {
    return remember(["¡Va! 😄", "Jajaja 😄 ¿Qué más me cuentas?", "Entendido 😊 Aquí sigo por si quieres platicar."][Math.floor(Math.random() * 3)]);
  }
  if (text.includes("?") || text.includes("¿")) {
    return remember("Buena pregunta 🤔 No tengo una IA de pago conectada, así que no puedo conocer la respuesta a todo. Si me das un poco más de contexto o haces una pregunta sencilla, intentaré orientarte con lo que sé 😊");
  }
  return remember("Te leo 😊 No tengo una IA externa conectada, pero puedo conversar con respuestas sencillas. Cuéntame un poco más o hazme una pregunta concreta y veré cómo ayudarte.");
}

Client.prototype.login = function chatLogin(...args) {
  if (!this.__chatHandlersInstalled) {
    this.__chatHandlersInstalled = true;
    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot || !message.content?.trim() || !this.user) return;
      try {
        // Only respond to an actual Discord reply to one of this bot's messages.
        if (!(await repliedToBot(message, this.user.id))) return;
        if (containsProfanity(message.content)) {
          return message.reply({ content: PROFANITY_REPLY, allowedMentions: { repliedUser: false } });
        }
        const answer = localReply(message, message.content);
        await message.reply({ content: answer, allowedMentions: { repliedUser: false } });
      } catch (error) {
        console.error("[chat] Error procesando mensaje:", error);
      }
    });
  }
  return originalLogin.apply(this, args);
};
