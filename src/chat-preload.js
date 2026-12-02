const { Client } = require("discord.js");

const originalLogin = Client.prototype.login;
const histories = new Map();
const MAX_HISTORY_MESSAGES = 12;
const API_TIMEOUT_MS = 25_000;
const GENERIC_ERROR = "Uy, ahora mismo no pude pensar una respuesta 😅 Inténtalo otra vez en un momento.";

// Normalize accents and common leetspeak, then test profanity as whole words while
// permitting punctuation/spacing between letters (e.g. "p.u.t4" or "m i e r d a").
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

async function getAIReply(message, input) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    console.error("[chat] OPENAI_API_KEY no está configurada.");
    return GENERIC_ERROR;
  }
  const endpoint = process.env.OPENAI_API_URL || "https://api.openai.com/v1/chat/completions";
  const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
  const historyKey = `${message.guildId}:${message.channelId}:${message.author.id}`;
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
          { role: "system", content: "Eres Luck, un bot amigable de Discord que conversa en español natural, cálido y breve. Responde la pregunta concreta y ayuda con dudas; usa emojis ocasionalmente sin exagerar. Adáptate al idioma del usuario si no escribe en español. No afirmes que has hecho acciones reales ni inventes datos; si no sabes algo, dilo con honestidad. Mantén un tono respetuoso y seguro. No uses insultos ni lenguaje vulgar." },
          ...history,
          { role: "user", content: input.slice(0, 2000) }
        ]
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      const details = await response.text().catch(() => "");
      console.error(`[chat] OpenAI API error status=${response.status}, model=${model}, endpoint=${endpoint}: ${details.slice(0, 1200)}`);
      return GENERIC_ERROR;
    }
    const data = await response.json();
    const answer = data.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      console.error("[chat] La API respondió sin contenido:", JSON.stringify(data).slice(0, 1000));
      return GENERIC_ERROR;
    }
    histories.set(historyKey, [...history, { role: "user", content: input.slice(0, 2000) }, { role: "assistant", content: answer }].slice(-MAX_HISTORY_MESSAGES));
    return answer.slice(0, 1900);
  } catch (error) {
    console.error(`[chat] Request failed (${error.name || "Error"}):`, error.message);
    return GENERIC_ERROR;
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
        // Only answer when the member explicitly replies to a message written by this bot.
        // Mentions or just typing "Luck" do not trigger a response.
        if (!(await repliedToBot(message, this.user.id))) return;
        if (containsProfanity(message.content)) {
          return message.reply({ content: "Oye.... No digas eso, eso no es bueno 😟", allowedMentions: { repliedUser: false } });
        }
        const answer = await getAIReply(message, message.content);
        await message.reply({ content: answer, allowedMentions: { repliedUser: false } });
      } catch (error) {
        console.error("[chat] Error procesando mensaje:", error);
      }
    });
  }
  return originalLogin.apply(this, args);
};
