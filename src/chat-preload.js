const { Client } = require("discord.js");

const originalLogin = Client.prototype.login;
const histories = new Map();
const MAX_HISTORY_MESSAGES = 12;
const API_TIMEOUT_MS = 20_000;

const BAD_WORD_PATTERNS = [
  /(?:^|[^a-z])p[\W_]*u[\W_]*t[\W_]*[ao](?:$|[^a-z])/i,
  /(?:^|[^a-z])m[\W_]*i[\W_]*e[\W_]*r[\W_]*d[\W_]*a(?:$|[^a-z])/i,
  /(?:^|[^a-z])c[\W_]*a[\W_]*b[\W_]*r[\W_]*o[\W_]*n(?:$|[^a-z])/i,
  /(?:^|[^a-z])p[\W_]*e[\W_]*n[\W_]*d[\W_]*e[\W_]*j[\W_]*[oa](?:$|[^a-z])/i,
  /(?:^|[^a-z])i[\W_]*d[\W_]*i[\W_]*o[\W_]*t[\W_]*[ao](?:$|[^a-z])/i,
  /(?:^|[^a-z])v[\W_]*e[\W_]*r[\W_]*g[\W_]*a(?:$|[^a-z])/i,
  /(?:^|[^a-z])c[\W_]*h[\W_]*i[\W_]*n[\W_]*g[\W_]*[ae](?:$|[^a-z])/i,
  /(?:^|[^a-z])f[\W_]*u[\W_]*c[\W_]*k(?:$|[^a-z])/i,
  /(?:^|[^a-z])b[\W_]*i[\W_]*t[\W_]*c[\W_]*h(?:$|[^a-z])/i
];

function normalizedForFilter(text) {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[4@]/g, "a").replace(/3/g, "e").replace(/[1!|]/g, "i")
    .replace(/0/g, "o").replace(/[5$]/g, "s").replace(/7/g, "t");
}
function containsProfanity(text) {
  const normalized = normalizedForFilter(text);
  return BAD_WORD_PATTERNS.some((pattern) => pattern.test(normalized));
}
function stripBotAddress(content, botId) {
  let text = content.replace(new RegExp(`<@!?${botId}>`, "g"), " ").trim();
  const call = String.raw`(?:hola\s+)?luck(?:\s+bot)?`;
  text = text.replace(new RegExp(`^${call}[\\s,:.!¿?¡-]*`, "i"), "");
  text = text.replace(new RegExp(`[\\s,:.!¿?¡-]*${call}$`, "i"), "");
  return text.replace(/\s+/g, " ").trim();
}
function isAddressed(message, botId) {
  if (message.mentions.users.has(botId)) return true;
  const reference = message.reference;
  if (reference?.messageId) {
    const cached = message.channel.messages.cache.get(reference.messageId);
    if (cached?.author?.id === botId) return true;
    return true; // Confirm uncached replies below before responding.
  }
  const escaped = message.guild?.members?.me?.displayName || "Luck";
  const name = escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const content = message.content.trim();
  return new RegExp(`^(?:hola\\s+)?${name}(?:\\s+bot)?(?:[\\s,:.!¿?¡-]+|$)`, "i").test(content)
    || new RegExp(`(?:^|[\\s,:.!¿?¡-])(?:hola\\s+)?${name}(?:\\s+bot)?[\\s,:.!¿?¡-]*$`, "i").test(content)
    // Also recognize the requested nickname even if the bot's server nickname differs.
    || /^(?:hola\s+)?luck(?:\s+bot)?(?:[\s,:.!¿?¡-]+|$)/i.test(content)
    || /(?:^|[\s,:.!¿?¡-])(?:hola\s+)?luck(?:\s+bot)?[\s,:.!¿?¡-]*$/i.test(content);
}

async function repliedToBot(message, botId) {
  if (!message.reference?.messageId) return false;
  const referenced = message.channel.messages.cache.get(message.reference.messageId)
    || await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
  return referenced?.author?.id === botId;
}

async function getAIReply(message, input) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return "¡Hola! 🙂 Para que pueda conversar y responder preguntas, falta configurar `OPENAI_API_KEY` en las variables de Railway.";
  }
  const endpoint = process.env.OPENAI_API_URL || "https://api.openai.com/v1/chat/completions";
  const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
  const historyKey = `${message.guildId}:${message.author.id}`;
  const history = histories.get(historyKey) || [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0.8,
        max_tokens: 300,
        messages: [
          { role: "system", content: "Eres Luck, un bot amigable de Discord que conversa en español natural, cálido y breve. Responde a la pregunta concreta, ayuda con dudas y usa emojis ocasionalmente sin exagerar. Adáptate al idioma del usuario si no escribe en español. No afirmes que has hecho acciones reales ni inventes datos; si no sabes algo, dilo con honestidad. Mantén un tono respetuoso y seguro." },
          ...history,
          { role: "user", content: input.slice(0, 2000) }
        ]
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      const details = await response.text().catch(() => "");
      console.error(`[chat] API respondió ${response.status}:`, details.slice(0, 500));
      return "Uy, ahora mismo no pude pensar una respuesta 😅 Inténtalo otra vez en un momento.";
    }
    const data = await response.json();
    const answer = data.choices?.[0]?.message?.content?.trim();
    if (!answer) return "Me quedé sin palabras 😅 ¿Me lo preguntas de otra manera?";
    const updated = [...history, { role: "user", content: input.slice(0, 2000) }, { role: "assistant", content: answer }].slice(-MAX_HISTORY_MESSAGES);
    histories.set(historyKey, updated);
    return answer.slice(0, 1900);
  } catch (error) {
    console.error("[chat] No se pudo obtener respuesta:", error.message);
    return "Tuve un problemita para responder 😟 ¿Lo intentas de nuevo en un momento?";
  } finally {
    clearTimeout(timeout);
  }
}

Client.prototype.login = function chatLogin(...args) {
  if (!this.__chatHandlersInstalled) {
    this.__chatHandlersInstalled = true;
    this.on("messageCreate", async (message) => {
      if (!message.guild || message.author.bot || !message.content?.trim() || !this.user) return;
      try {
        const addressed = isAddressed(message, this.user.id);
        const replyToBot = await repliedToBot(message, this.user.id);
        if (!addressed && !replyToBot) return;
        const text = stripBotAddress(message.content, this.user.id);
        if (containsProfanity(text)) {
          return message.reply({
            content: "Oye.... No digas eso, eso no es bueno 😟",
            allowedMentions: { repliedUser: false }
          });
        }
        if (!text) {
          return message.reply({ content: "¡Hola! 😊 ¿Qué necesitas?", allowedMentions: { repliedUser: false } });
        }
        const answer = await getAIReply(message, text);
        await message.reply({ content: answer, allowedMentions: { repliedUser: false } });
      } catch (error) {
        console.error("[chat] Error procesando mensaje:", error);
      }
    });
  }
  return originalLogin.apply(this, args);
};
