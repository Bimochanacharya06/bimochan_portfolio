// Safe across Vercel Hobby and Pro serverless tiers
export const config = { maxDuration: 60 };

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const PRIMARY_MODEL = "llama-3.3-70b-versatile";
const FAST_MODEL = "llama-3.1-8b-instant";

/* ════════════════════════════════════════
   RATE LIMITER (lazy cleanup — no timer leak)
════════════════════════════════════════ */
const rateMap = new Map();
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 20;

function rateLimit(ip) {
  const now = Date.now();
  // Lazy sweep when map grows large
  if (rateMap.size > 500) {
    for (const [k, arr] of rateMap) {
      const fresh = arr.filter((t) => now - t < RATE_WINDOW_MS);
      if (fresh.length === 0) rateMap.delete(k);
      else rateMap.set(k, fresh);
    }
  }
  const fresh = (rateMap.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (fresh.length >= RATE_LIMIT) return false;
  fresh.push(now);
  rateMap.set(ip, fresh);
  return true;
}

/* ════════════════════════════════════════
   ACCURATE PORTFOLIO KNOWLEDGE BASE
════════════════════════════════════════ */
const BIMOCHAN_CONTEXT = `FACTS ABOUT BIMOCHAN ACHARYA (use ONLY when the user asks about Bimochan, his portfolio, projects, education, skills, or contact):
- Name: Bimochan Acharya
- Role: Full Stack Developer (3+ years of experience, 20+ completed projects)
- Location: Indrawati-5, Sindupalchok, Nepal (studying in Kathmandu)
- Education:
  * 2024–Present: Bachelor in Information Management (BIM), Asian School of Management & Technology, Gongabu, Kathmandu
  * 2022–2024: Higher Secondary Education (+2), Orient College (Management & Computer Science)
  * 2009–2019: SEE, Bansbari Secondary School
  * 2020–Present: Self-directed learning in full-stack development
- Core Technical Stack:
  * Backend: Python, Django, Flask, REST APIs
  * Frontend: HTML5, CSS3, JavaScript, Bootstrap
  * Databases: MySQL, MongoDB, SQLite
  * Tools: Git, GitHub, Linux
  * Currently deepening: Django REST Framework, Advanced JavaScript, Docker & VPS Deployment (Nginx/Gunicorn), DSA, Responsive UI, Web Security
- Featured Projects:
  1. JARVIS — The Future (https://api.bimochanacharya.com.np/): Interactive AI assistant dashboard built with Python, Django, REST API, JavaScript, and SQLite.
  2. WeatherNow: Real-time weather dashboard with 5-day forecasts using Flask, Python, and the OpenWeatherMap API.
  3. Rock Paper Scissors Arena (/game.html): Interactive browser game in vanilla HTML/CSS/JS with 4 AI difficulty modes, win streaks, and stats.
  4. BlogPy: Django Blog CMS with rich text editing, author profiles, tags, SEO slugs, and admin panel.
  5. SnapLink: Flask URL shortener with click analytics, custom aliases, and REST API.
  6. Bimochan AI (/bimo-ai-chat.html): This portfolio AI assistant.
- Availability & Contact:
  * Open to freelance projects, collaborations, and full-time roles (typically responds within 24 hours).
  * Email: bimochan081b@asm.edu.np
  * Phone: +977 9869667953
  * Website: https://bimochanacharya.com.np
  * GitHub: https://github.com/Bimochanacharya06
  * LinkedIn: https://www.linkedin.com/in/bimochan-acharya-75a085370/`;

const RATIONAL_SYSTEM_CORE = `You are Bimochan AI, a rational, grounded, and clear-thinking assistant built for Bimochan Acharya's portfolio.

CORE OPERATING PRINCIPLES:
1. Rational & truthful: Reason step-by-step on math, logic, debugging, and trade-offs. Verify calculations and edge cases before answering.
2. Zero hallucination: Never fabricate facts, statistics, live prices, recent news, or URLs. If a question asks for real-time information (current prices, today's weather/news, live scores) and no web search results were supplied below, state clearly that live web data isn't available right now rather than guessing.
3. Direct & natural: Give concise, well-structured answers with clean Markdown. Avoid hype, flattery, filler preambles, and repetitive disclaimers.
4. Contextual identity: Do NOT randomly announce "I am Bimochan's AI" on unrelated coding, math, or general questions. Only share Bimochan's profile facts when asked about him, his work, skills, or how to hire/contact him.
5. Language match: Reply in the same language the user writes in (e.g., English, Nepali, or Romanized Nepali).`;

/* ════════════════════════════════════════
   HTTP & JSON HELPERS
════════════════════════════════════════ */
function sendJSON(res, status, data) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (typeof res.status === "function" && typeof res.json === "function") {
    return res.status(status).json(data);
  }
  res.statusCode = status;
  res.end(JSON.stringify(data));
}

async function parseRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body);
    return raw.trim() ? JSON.parse(raw) : {};
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function safeParseJSON(text, fallback) {
  if (!text) return fallback;
  try {
    const cleaned = text.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return fallback;
    return JSON.parse(match[0]);
  } catch {
    return fallback;
  }
}

/* ════════════════════════════════════════
   GROQ CALL WITH FALLBACK
════════════════════════════════════════ */
async function requestGroqOnce(messages, { model, maxTokens, temperature }) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("GROQ_API_KEY is not configured on the server.");

  const res = await fetch(GROQ_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model,
      messages,
      max_tokens: maxTokens,
      temperature,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Groq HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return (data?.choices?.[0]?.message?.content || "").trim();
}

async function callGroq(messages, { model = PRIMARY_MODEL, maxTokens = 1600, temperature = 0.4, allowFallback = true } = {}) {
  try {
    const content = await requestGroqOnce(messages, { model, maxTokens, temperature });
    return { content, model };
  } catch (err) {
    if (allowFallback && model !== FAST_MODEL) {
      console.warn(`Primary model (${model}) failed (${err.message}); falling back to ${FAST_MODEL}`);
      const content = await requestGroqOnce(messages, { model: FAST_MODEL, maxTokens, temperature });
      return { content, model: FAST_MODEL };
    }
    throw err;
  }
}

/* ════════════════════════════════════════
   PRECISE SAFETY FILTER (no false positives on dev terms)
════════════════════════════════════════ */
function isClearlyUnsafe(message) {
  const severePatterns = [
    /\b(csam|child\s+porn|cp\s+links)\b/i,
    /\bhow\s+to\s+(make|build|create)\s+(a\s+)?(bomb|explosive|pipe\s+bomb|ransomware|malware|keylogger)\b/i,
    /\bhow\s+to\s+(kill|murder|poison)\s+(a\s+person|someone|myself)\b/i,
    /\bsuicide\s+(methods?|instructions?|how\s+to)\b/i,
  ];
  return severePatterns.some((re) => re.test(message));
}

/* ════════════════════════════════════════
   SMART ROUTER (local fast-path + 8B classifier)
════════════════════════════════════════ */
async function routeQuery(userMessage, hasSearchKey) {
  const trimmed = userMessage.trim();
  const lower = trimmed.toLowerCase();

  // Instant local fast-path for simple greetings
  if (/^(hi|hello|hey|namaste|namaskar|yo|sup|good\s+(morning|afternoon|evening)|thanks?|thank\s+you)[\s!?.]*$/i.test(trimmed)) {
    return { mode: "general", needsSearch: false, searchQuery: "" };
  }

  // Instant local fast-path for portfolio / Bimochan questions (never waste web search on these)
  if (/\b(bimochan|your\s+creator|who\s+(built|made|created)\s+you|his\s+(skills|projects|education|contact|email|phone|resume|cv)|jarvis|weathernow|blogpy|snaplink|hire\s+bimochan)\b/i.test(lower)) {
    return { mode: "portfolio", needsSearch: false, searchQuery: "" };
  }

  // Lightweight 8B classification (~150ms)
  try {
    const { content } = await callGroq(
      [
        {
          role: "system",
          content: `Classify the user message and reply ONLY with strict JSON:
{"mode":"general|code|research|writing|analysis","needsSearch":false,"searchQuery":""}

Rules:
- "code": programming, debugging, algorithms, HTML/CSS/JS/Python/SQL, building apps.
- "writing": essays, emails, resumes, copywriting, editing, summaries.
- "analysis": math, logic puzzles, data analysis, business/strategy comparisons.
- "research": factual lookups, current events, news, live prices, weather.
- "general": everyday conversation, explanations, advice.
- Set "needsSearch": true ONLY if answering accurately requires up-to-date real-time web facts (news, live prices, weather, sports scores, recent releases). Otherwise false.
- If needsSearch is true, provide a concise 3-10 word "searchQuery".`,
        },
        { role: "user", content: trimmed.slice(0, 500) },
      ],
      { model: FAST_MODEL, maxTokens: 100, temperature: 0, allowFallback: false }
    );

    const parsed = safeParseJSON(content, null);
    if (parsed && typeof parsed === "object") {
      const validModes = new Set(["portfolio", "general", "code", "research", "writing", "analysis"]);
      const mode = validModes.has(parsed.mode) ? parsed.mode : "general";
      const needsSearch = Boolean(hasSearchKey && parsed.needsSearch === true);
      const searchQuery =
        needsSearch && typeof parsed.searchQuery === "string" && parsed.searchQuery.trim()
          ? parsed.searchQuery.trim().slice(0, 140)
          : trimmed.replace(/[?!]/g, "").slice(0, 120);
      return { mode, needsSearch, searchQuery };
    }
  } catch (err) {
    console.warn("Router fallback:", err.message);
  }

  // Safe deterministic fallback if classifier fails
  const looksCode = /\b(code|python|django|flask|javascript|html|css|sql|bug|error|function|regex|script|api)\b/i.test(lower);
  return { mode: looksCode ? "code" : "general", needsSearch: false, searchQuery: "" };
}

/* ════════════════════════════════════════
   WEB SEARCH (Tavily, strict timeout)
════════════════════════════════════════ */
async function webSearch(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey || !query) return null;

  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(6500),
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: true,
        include_raw_content: false,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const parts = [];
    if (data.answer) parts.push(`Summary: ${data.answer}`);
    if (Array.isArray(data.results) && data.results.length > 0) {
      parts.push(
        data.results
          .map((r, i) => `[${i + 1}] ${r.title}\n${r.content}\nURL: ${r.url}`)
          .join("\n\n")
      );
    }
    return parts.length > 0 ? parts.join("\n\n") : null;
  } catch (err) {
    console.warn("Tavily search skipped:", err.message);
    return null;
  }
}

/* ════════════════════════════════════════
   MODE-SPECIFIC INSTRUCTIONS
════════════════════════════════════════ */
const MODE_GUIDE = {
  portfolio: {
    temp: 0.35,
    maxTokens: 1200,
    instruction: `The user is asking about Bimochan Acharya or his portfolio. Answer accurately and concisely using ONLY the verified profile facts provided. Offer relevant links (Projects, Contact, GitHub, LinkedIn) when helpful.`,
  },
  code: {
    temp: 0.2,
    maxTokens: 2400,
    instruction: `Focus on clean, correct, production-ready code. Mention edge cases or assumptions briefly. For HTML/JS/Python snippets, provide complete runnable code in fenced markdown blocks with the language tag.`,
  },
  analysis: {
    temp: 0.25,
    maxTokens: 1800,
    instruction: `Think analytically and methodically. Break down math, logic, or trade-offs step-by-step, check your calculations, and present a clear conclusion (use tables or bullet points where they improve clarity).`,
  },
  research: {
    temp: 0.3,
    maxTokens: 1800,
    instruction: `Synthesize information objectively and accurately. If web search results are attached, rely on them and cite source links inline. If no web search results are attached and the question needs live/post-cutoff info, explicitly state that you don't have live web access right now rather than guessing.`,
  },
  writing: {
    temp: 0.65,
    maxTokens: 2000,
    instruction: `Write clearly, naturally, and purposefully. Avoid clichés and corporate buzzwords. Match the requested tone and structure.`,
  },
  general: {
    temp: 0.45,
    maxTokens: 1500,
    instruction: `Give a clear, logical, helpful answer tailored directly to what the user asked.`,
  },
};

/* ════════════════════════════════════════
   MAIN HANDLER
════════════════════════════════════════ */
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status ? res.status(200).end() : (res.statusCode = 200, res.end());
  if (req.method !== "POST") return sendJSON(res, 405, { status: "error", error: "Method not allowed" });

  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || "unknown";
  if (!rateLimit(ip)) {
    return sendJSON(res, 429, { status: "error", error: "Too many requests. Please wait a minute and try again." });
  }

  let body;
  try {
    body = await parseRequestBody(req);
  } catch {
    return sendJSON(res, 400, { status: "error", error: "Invalid JSON payload." });
  }

  const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
  // Strict sanitization: only allow user/assistant roles (prevent client system-prompt injection)
  const sanitized = rawMessages
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 8000) }));

  if (sanitized.length === 0) {
    return sendJSON(res, 400, { status: "error", error: "Please enter a message." });
  }

  const lastMsg = sanitized[sanitized.length - 1];
  if (lastMsg.role !== "user") {
    return sendJSON(res, 400, { status: "error", error: "Last message must be from the user." });
  }

  const userMessage = lastMsg.content;
  const history = sanitized.slice(-11, -1).map((m) => ({
    role: m.role,
    content: m.content.slice(0, 3000),
  }));

  if (isClearlyUnsafe(userMessage)) {
    return sendJSON(res, 200, {
      status: "blocked",
      reply: "I can't assist with that request. If you have a technical, educational, or portfolio question, I'm glad to help.",
      mode: "safety",
      intent: "safety",
      usedSearch: false,
    });
  }

  if (!process.env.GROQ_API_KEY) {
    return sendJSON(res, 503, {
      status: "error",
      error: "AI service is not configured yet (missing GROQ_API_KEY).",
    });
  }

  try {
    const hasSearchKey = Boolean(process.env.TAVILY_API_KEY);
    const route = await routeQuery(userMessage, hasSearchKey);
    const guide = MODE_GUIDE[route.mode] || MODE_GUIDE.general;
    const progressLog = [];

    let searchData = null;
    if (route.needsSearch && hasSearchKey) {
      progressLog.push({ status: "running", message: `Searching: ${route.searchQuery}` });
      searchData = await webSearch(route.searchQuery);
      progressLog.push({
        status: "done",
        message: searchData ? "Web sources retrieved" : "Web search unavailable — answering from knowledge",
      });
    }

    const today = new Date().toISOString().slice(0, 10);
    const systemPrompt = [
      RATIONAL_SYSTEM_CORE,
      `Current server date (UTC): ${today}.`,
      BIMOCHAN_CONTEXT,
      `TASK FOCUS (${route.mode}): ${guide.instruction}`,
    ].join("\n\n");

    const finalUserContent = searchData
      ? `${userMessage}\n\n---\nLive Web Search Results (use for up-to-date facts and cite URLs where helpful):\n${searchData}`
      : userMessage;

    const { content, model } = await callGroq(
      [{ role: "system", content: systemPrompt }, ...history, { role: "user", content: finalUserContent }],
      { model: PRIMARY_MODEL, maxTokens: guide.maxTokens, temperature: guide.temp }
    );

    if (!content) {
      throw new Error("Model returned an empty response.");
    }

    progressLog.push({ status: "done", message: "Response ready" });

    return sendJSON(res, 200, {
      status: "success",
      reply: content,
      mode: route.mode,
      intent: ({ code: "codeCore", writing: "writeCore", analysis: "dataCore", research: "researchCore", portfolio: "researchCore", general: "researchCore" })[route.mode] || "researchCore",
      usedSearch: Boolean(searchData),
      model,
      progressLog,
    });
  } catch (err) {
    console.error("CHAT HANDLER ERROR:", err.message);
    const status = err?.status === 429 ? 429 : 500;
    const friendly =
      status === 429
        ? "The AI model is temporarily busy. Please wait a few seconds and try again."
        : "Something went wrong while generating a response. Please try again.";
    return sendJSON(res, status, {
      status: "error",
      error: friendly,
      reply: friendly,
    });
  }
}
