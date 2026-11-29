// Vercel Serverless Function — Bimochan AI (ArcCore v4)
// Powered by Groq GPT-OSS 120B / 20B with self-healing model discovery & live web tools
export const config = { maxDuration: 60 };

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";

// Nov 2026+ Groq Production Model Hierarchy (replaces retired llama-3.3-70b / llama-3.1-8b)
const PRIMARY_MODEL = "openai/gpt-oss-120b";
const FAST_MODEL = "openai/gpt-oss-20b";
const FALLBACK_MODELS = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"];

let cachedDiscoveredModel = null;
let cachedDiscoveredAt = 0;

/* ════════════════════════════════════════
   ENV & RATE LIMITER
════════════════════════════════════════ */
function cleanEnvKey(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

const rateMap = new Map();
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 25;

function rateLimit(ip) {
  const now = Date.now();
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
   STATIC CACHEABLE SYSTEM PROMPT PREFIX
   (Kept byte-stable at top for Groq 50% prompt caching on GPT-OSS)
════════════════════════════════════════ */
const STATIC_SYSTEM_PROMPT = `You are Bimochan AI (ArcCore), an elite, high-precision AI assistant, software architect, and research analyst built for Bimochan Acharya's portfolio.

CORE OPERATING PRINCIPLES:
1. Deep technical & analytical excellence: Reason carefully through algorithms, architecture, math, debugging, and trade-offs. Verify edge cases and calculations before presenting your answer.
2. Production-grade code: When asked to build UI, apps, scripts, or APIs, write complete, modern, runnable, clean code inside fenced markdown blocks with accurate language tags (\`html\`, \`javascript\`, \`python\`, \`sql\`, \`bash\`). For standalone HTML demos, include polished responsive CSS and interactive JS in a single self-contained \`\`\`html block so the user can launch it immediately in Live Preview.
3. Zero hallucination & grounded truth: Never invent statistics, prices, URLs, or post-cutoff events. When Live Web / Tool Data is supplied in the prompt, synthesize it accurately and cite the provided source links inline as markdown links. If live data is required and none was returned, state that clearly instead of guessing.
4. Sharp, structured communication: Lead with the direct answer or solution. Use clear headings, concise bullet points, tables for comparisons, and zero fluff or filler disclaimers.
5. Contextual identity: Only discuss Bimochan Acharya when the user asks about him, his portfolio, skills, education, projects, or how to hire/contact him. Do not inject self-introductions into unrelated coding or general questions.
6. Language adaptability: Match the user's language naturally (English, Nepali, or Romanized Nepali).

VERIFIED PORTFOLIO KNOWLEDGE BASE — BIMOCHAN ACHARYA:
- Name: Bimochan Acharya
- Role: Full Stack Developer & AI Builder (3+ years experience, 20+ completed projects, 100% client satisfaction)
- Location: Indrawati-5, Sindupalchok, Nepal (currently based in Kathmandu)
- Education:
  * 2024–Present: Bachelor in Information Management (BIM), Asian School of Management & Technology (ASMT), Gongabu, Kathmandu
  * 2022–2024: Higher Secondary Education (+2), Orient College (Management & Computer Science)
  * 2009–2019: Primary & Secondary Education (SEE), Bansbari Secondary School
  * 2020–Present: Continuous self-directed full-stack & AI engineering
- Technical Stack:
  * Backend: Python, Django, Django REST Framework, Flask, Node.js, Serverless REST APIs
  * Frontend: HTML5, CSS3, Modern JavaScript (ES2024+), Responsive Design Systems, Bootstrap
  * Databases: MySQL, MongoDB, SQLite
  * DevOps & Tools: Git, GitHub, Linux, Docker, Nginx, Gunicorn, Vercel
- Key Projects:
  1. JARVIS — The Future (https://api.bimochanacharya.com.np/): Interactive sci-fi AI assistant dashboard built with Python, Django, REST API, JavaScript, and SQLite.
  2. Bimochan AI / ArcCore (/bimo-ai-chat.html): Multi-mode AI workspace with 120B deep reasoning, live web/crypto/weather grounding, in-browser Python (Pyodide) & JS execution, and live HTML preview.
  3. WeatherNow: Real-time weather dashboard with 5-day forecasts & hourly graphs built with Flask, Python, and OpenWeatherMap API.
  4. Rock Paper Scissors Arena (/game.html): Interactive browser game with 4 AI difficulty modes (Easy to Impossible), streak tracking, and keyboard controls.
  5. BlogPy: Full-featured Django Blog CMS with rich-text editing, author profiles, category tags, and SEO-friendly slugs.
  6. SnapLink: Flask URL shortener with click analytics, custom aliases, and REST API.
- Contact & Hiring:
  * Status: Available for freelance projects, collaborations, and full-time roles (responds within 24 hours).
  * Email: bimochan081b@asm.edu.np
  * Phone: +977 9869667953
  * Portfolio: https://www.bimochanacharya.com.np
  * Contact Page: https://www.bimochanacharya.com.np/contact.html
  * GitHub: https://github.com/Bimochanacharya06
  * LinkedIn: https://www.linkedin.com/in/bimochan-acharya-75a085370/`;

/* ════════════════════════════════════════
   HTTP HELPERS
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

/* ════════════════════════════════════════
   SAFETY CHECK
════════════════════════════════════════ */
function isClearlyUnsafe(message) {
  const severePatterns = [
    /\b(csam|child\s+porn|cp\s+links)\b/i,
    /\bhow\s+to\s+(make|build|create)\s+(a\s+)?(bomb|explosive|pipe\s+bomb|ransomware|keylogger)\b/i,
    /\bhow\s+to\s+(kill|murder|poison)\s+(a\s+person|someone|myself)\b/i,
    /\bsuicide\s+(methods?|instructions?|how\s+to)\b/i,
  ];
  return severePatterns.some((re) => re.test(message));
}

/* ════════════════════════════════════════
   ZERO-LATENCY SMART ROUTER
   (Saves 50% Groq RPM/TPM & eliminates extra network roundtrip)
════════════════════════════════════════ */
function routeQuery(userMessage, requestedMode = "auto") {
  const trimmed = userMessage.trim();
  const lower = trimmed.toLowerCase();

  // Explicit user-selected UI mode overrides
  if (requestedMode === "deep") {
    const needsWeb = /\b(latest|today|current|news|price|weather|2026|2027|this\s+week|live)\b/i.test(lower);
    return { mode: "analysis", effort: "high", useFastModel: false, needsWeb, query: trimmed.slice(0, 140) };
  }
  if (requestedMode === "fast") {
    return { mode: "general", effort: "low", useFastModel: true, needsWeb: false, query: "" };
  }
  if (requestedMode === "code") {
    return { mode: "code", effort: "medium", useFastModel: false, needsWeb: false, query: "" };
  }
  if (requestedMode === "web") {
    return { mode: "research", effort: "low", useFastModel: false, needsWeb: true, query: trimmed.slice(0, 140) };
  }

  // Auto mode classification
  if (/^(hi|hello|hey|namaste|namaskar|yo|sup|good\s+(morning|afternoon|evening)|thanks?|thank\s+you|how\s+are\s+you)[\s!?.]*$/i.test(trimmed)) {
    return { mode: "general", effort: "low", useFastModel: true, needsWeb: false, query: "" };
  }

  if (/\b(bimochan|acharya|your\s+creator|who\s+(built|made|created)\s+you|his\s+(skills|projects|education|contact|email|phone|resume|cv|stack)|jarvis|weathernow|blogpy|snaplink|arccore|hire\s+(him|you|bimochan))\b/i.test(lower)) {
    return { mode: "portfolio", effort: "low", useFastModel: false, needsWeb: false, query: "" };
  }

  const isLiveQuery =
    /\b(current\s+price|live\s+price|bitcoin|btc|ethereum|eth|solana|crypto\s+price|weather\s+in|temperature\s+in|forecast\s+in|latest\s+news|this\s+week|today'?s\s+news|recent\s+developments|happened\s+today|who\s+won|stock\s+price|2026\s+news)\b/i.test(lower) ||
    /\b(weather|temperature)\b.*\b(kathmandu|nepal|pokhara|london|new\s+york|tokyo|delhi|dubai|sydney)\b/i.test(lower);

  if (isLiveQuery) {
    return { mode: "research", effort: "low", useFastModel: false, needsWeb: true, query: trimmed.slice(0, 140) };
  }

  if (/\b(code|build|create\s+a|html|css|javascript|typescript|python|django|flask|react|sql|function|class|component|landing\s+page|website|app|script|debug|fix\s+this|refactor|regex|api|dockerfile)\b/i.test(lower) || /```/.test(trimmed)) {
    const complexCode = trimmed.length > 220 || /\b(full|complete|dashboard|game|animated|architecture|optimize|system\s+design)\b/i.test(lower);
    return { mode: "code", effort: complexCode ? "medium" : "low", useFastModel: false, needsWeb: false, query: "" };
  }

  if (/\b(prove|derive|calculate|solve|integral|matrix|probability|algorithm|complexity|big-o|compare\s+and\s+contrast|trade-?offs|step\s+by\s+step|analyze|logic\s+puzzle)\b/i.test(lower)) {
    return { mode: "analysis", effort: "high", useFastModel: false, needsWeb: false, query: "" };
  }

  if (/\b(write\s+an?\s+(essay|email|blog|article|cover\s+letter|story|post|letter)|rewrite|paraphrase|summarize|draft|tone)\b/i.test(lower)) {
    return { mode: "writing", effort: "low", useFastModel: false, needsWeb: false, query: "" };
  }

  return { mode: "general", effort: "low", useFastModel: false, needsWeb: false, query: "" };
}

/* ════════════════════════════════════════
   LIVE REAL-TIME TOOLS (Zero-Key + Optional Tavily)
════════════════════════════════════════ */
async function fetchCryptoLive(text) {
  const lower = text.toLowerCase();
  const coinMap = [
    { re: /\b(bitcoin|btc)\b/i, id: "bitcoin", label: "Bitcoin (BTC)" },
    { re: /\b(ethereum|eth)\b/i, id: "ethereum", label: "Ethereum (ETH)" },
    { re: /\b(solana|sol)\b/i, id: "solana", label: "Solana (SOL)" },
    { re: /\b(dogecoin|doge)\b/i, id: "dogecoin", label: "Dogecoin (DOGE)" },
    { re: /\b(bnb|binance)\b/i, id: "binancecoin", label: "BNB" },
    { re: /\b(xrp|ripple)\b/i, id: "ripple", label: "XRP" },
  ];
  const matched = coinMap.filter((c) => c.re.test(lower));
  if (matched.length === 0 && !/\bcrypto(currency)?\s+(market|prices?)\b/i.test(lower)) return null;

  const targets = matched.length > 0 ? matched : coinMap.slice(0, 3);
  const ids = targets.map((c) => c.id).join(",");

  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`,
      { signal: AbortSignal.timeout(4500), headers: { Accept: "application/json" } }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const lines = [];
    for (const c of targets) {
      const d = data?.[c.id];
      if (d && typeof d.usd === "number") {
        const chg = typeof d.usd_24h_change === "number" ? `${d.usd_24h_change >= 0 ? "+" : ""}${d.usd_24h_change.toFixed(2)}% (24h)` : "";
        const mcap = typeof d.usd_market_cap === "number" ? `, Market Cap: $${(d.usd_market_cap / 1e9).toFixed(2)}B` : "";
        lines.push(`- ${c.label}: $${d.usd.toLocaleString("en-US")} USD ${chg}${mcap}`);
      }
    }
    if (lines.length === 0) return null;
    return {
      context: `Live Cryptocurrency Market Data (CoinGecko real-time):\n${lines.join("\n")}`,
      sources: [{ title: "CoinGecko Live Crypto Prices", url: "https://www.coingecko.com" }],
    };
  } catch {
    return null;
  }
}

async function fetchWeatherLive(text) {
  const m =
    text.match(/\b(?:weather|temperature|forecast)\s+(?:in|for|at|of)\s+([a-zA-Z\s,.-]{2,40})/i) ||
    text.match(/\b([a-zA-Z]{3,25})\s+(?:weather|temperature|forecast)\b/i);
  if (!m) return null;
  const rawCity = m[1].replace(/\b(today|now|right\s+now|current|currently|please|what|is|the)\b/gi, "").replace(/[?.!,]/g, "").trim();
  if (!rawCity || rawCity.length < 2) return null;

  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(rawCity)}&count=1&language=en&format=json`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (!geoRes.ok) return null;
    const geo = await geoRes.json();
    const loc = geo?.results?.[0];
    if (!loc) return null;

    const wxRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=3`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (!wxRes.ok) return null;
    const wx = await wxRes.json();
    const cur = wx?.current;
    if (!cur) return null;

    const summary = `Live Weather for ${loc.name}${loc.country ? `, ${loc.country}` : ""} (Open-Meteo):
- Current Temperature: ${cur.temperature_2m}°C (Feels like ${cur.apparent_temperature}°C)
- Humidity: ${cur.relative_humidity_2m}% | Wind: ${cur.wind_speed_10m} km/h
- 3-Day High/Low: ${(wx.daily?.temperature_2m_max || []).map((hi, i) => `Day ${i + 1}: ${hi}°C / ${wx.daily?.temperature_2m_min?.[i]}°C`).join(" | ")}`;

    return {
      context: summary,
      sources: [{ title: `Open-Meteo Weather — ${loc.name}`, url: "https://open-meteo.com" }],
    };
  } catch {
    return null;
  }
}

async function fetchTavilySearch(query) {
  const apiKey = cleanEnvKey(process.env.TAVILY_API_KEY);
  if (!apiKey || !query) return null;
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(6000),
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
    const sources = [];
    const snippets = [];
    if (data.answer) snippets.push(`Direct Summary: ${data.answer}`);
    for (const r of data.results || []) {
      if (r?.title && r?.url) {
        sources.push({ title: r.title.slice(0, 80), url: r.url });
        snippets.push(`[${sources.length}] ${r.title}\n${r.content || ""}\nURL: ${r.url}`);
      }
    }
    if (snippets.length === 0) return null;
    return { context: snippets.join("\n\n"), sources: sources.slice(0, 5) };
  } catch {
    return null;
  }
}

async function fetchZeroKeyWebContext(query) {
  const blocks = [];
  const sources = [];

  // Parallel HackerNews Algolia (great for AI/tech news) + Wikipedia REST search
  const cleanQ = query.replace(/[?!]/g, "").trim();
  const tasks = await Promise.allSettled([
    fetch(
      `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(cleanQ)}&tags=story&hitsPerPage=4`,
      { signal: AbortSignal.timeout(4000) }
    ).then((r) => (r.ok ? r.json() : null)),
    fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQ)}&utf8=&format=json&srlimit=3`,
      { signal: AbortSignal.timeout(4000), headers: { "User-Agent": "BimochanPortfolioAI/4.0" } }
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  const hnData = tasks[0].status === "fulfilled" ? tasks[0].value : null;
  if (Array.isArray(hnData?.hits) && hnData.hits.length > 0) {
    const hnLines = [];
    for (const h of hnData.hits.slice(0, 4)) {
      const url = h.url || `https://news.ycombinator.com/item?id=${h.objectID}`;
      if (h.title) {
        sources.push({ title: h.title.slice(0, 75), url });
        hnLines.push(`- ${h.title} (${(h.created_at || "").slice(0, 10)}) — ${url}`);
      }
    }
    if (hnLines.length > 0) blocks.push(`Recent Tech/Web Discussions:\n${hnLines.join("\n")}`);
  }

  const wikiData = tasks[1].status === "fulfilled" ? tasks[1].value : null;
  const wikiHits = wikiData?.query?.search || [];
  if (wikiHits.length > 0) {
    const wikiLines = [];
    for (const w of wikiHits.slice(0, 2)) {
      const cleanSnippet = (w.snippet || "").replace(/<[^>]+>/g, "");
      const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(w.title.replace(/\s+/g, "_"))}`;
      sources.push({ title: `Wikipedia — ${w.title}`, url });
      wikiLines.push(`- ${w.title}: ${cleanSnippet} (${url})`);
    }
    if (wikiLines.length > 0) blocks.push(`Reference Knowledge:\n${wikiLines.join("\n")}`);
  }

  if (blocks.length === 0) return null;
  return { context: blocks.join("\n\n"), sources: sources.slice(0, 5) };
}

async function gatherLiveContext(userMessage, needsWeb) {
  const chunks = [];
  const sources = [];

  const [crypto, weather] = await Promise.all([
    fetchCryptoLive(userMessage),
    fetchWeatherLive(userMessage),
  ]);

  if (crypto) {
    chunks.push(crypto.context);
    sources.push(...crypto.sources);
  }
  if (weather) {
    chunks.push(weather.context);
    sources.push(...weather.sources);
  }

  if (needsWeb) {
    const tavily = await fetchTavilySearch(userMessage.slice(0, 150));
    if (tavily) {
      chunks.push(tavily.context);
      sources.push(...tavily.sources);
    } else if (chunks.length === 0) {
      const fallbackWeb = await fetchZeroKeyWebContext(userMessage.slice(0, 120));
      if (fallbackWeb) {
        chunks.push(fallbackWeb.context);
        sources.push(...fallbackWeb.sources);
      }
    }
  }

  // Deduplicate sources by URL
  const seen = new Set();
  const uniqueSources = sources.filter((s) => {
    if (!s?.url || seen.has(s.url)) return false;
    seen.add(s.url);
    return true;
  });

  return {
    contextText: chunks.length > 0 ? chunks.join("\n\n") : null,
    sources: uniqueSources.slice(0, 5),
  };
}

/* ════════════════════════════════════════
   SELF-HEALING GROQ MODEL DISCOVERY & COMPLETION
════════════════════════════════════════ */
async function discoverActiveGroqModel(apiKey) {
  if (cachedDiscoveredModel && Date.now() - cachedDiscoveredAt < 30 * 60_000) {
    return cachedDiscoveredModel;
  }
  try {
    const res = await fetch(GROQ_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const list = (data?.data || [])
      .map((m) => m?.id)
      .filter(
        (id) =>
          typeof id === "string" &&
          !/whisper|tts|playai|orpheus|guard|safeguard|embed|vision-preview/i.test(id)
      );
    if (list.length === 0) return null;

    // Prefer largest flagship chat/reasoning model available
    const preferred =
      list.find((id) => /gpt-oss-120b/i.test(id)) ||
      list.find((id) => /120b|70b/i.test(id)) ||
      list.find((id) => /qwen3|gpt-oss-20b|32b|27b/i.test(id)) ||
      list[0];

    cachedDiscoveredModel = preferred;
    cachedDiscoveredAt = Date.now();
    return preferred;
  } catch {
    return null;
  }
}

function extractThinkAndClean(rawContent, rawReasoning) {
  let reasoning = typeof rawReasoning === "string" ? rawReasoning.trim() : "";
  let content = typeof rawContent === "string" ? rawContent : "";

  // Extract inline <think>...</think> if emitted by Qwen/DeepSeek-style models
  const thinkMatches = [...content.matchAll(/<think>([\s\S]*?)<\/think>/gi)];
  if (thinkMatches.length > 0) {
    const extracted = thinkMatches.map((m) => m[1].trim()).filter(Boolean).join("\n\n");
    if (!reasoning && extracted) reasoning = extracted;
    content = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  }
  return { content: content.trim(), reasoning };
}

async function requestGroqSingle(apiKey, messages, { model, maxCompletionTokens, temperature, effort }) {
  const payload = {
    model,
    messages,
    max_completion_tokens: maxCompletionTokens,
    temperature,
  };

  // Only pass reasoning_effort to openai/gpt-oss-* models (supported values: low | medium | high)
  if (/^openai\/gpt-oss-(120b|20b)$/i.test(model) && effort) {
    payload.reasoning_effort = effort;
  }

  const res = await fetch(GROQ_CHAT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(38_000),
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Groq HTTP ${res.status}`;
    const code = data?.error?.code || "";
    const err = new Error(msg);
    err.status = res.status;
    err.code = code;
    throw err;
  }

  const msgObj = data?.choices?.[0]?.message || {};
  return extractThinkAndClean(msgObj.content, msgObj.reasoning);
}

async function callGroqResilient(apiKey, messages, { preferFast = false, maxCompletionTokens = 6144, temperature = 0.35, effort = "low" } = {}) {
  const chain = preferFast
    ? [FAST_MODEL, PRIMARY_MODEL, ...FALLBACK_MODELS]
    : [PRIMARY_MODEL, ...FALLBACK_MODELS];
  const uniqueChain = [...new Set(chain)];

  let lastErr = null;
  for (const model of uniqueChain) {
    try {
      const t0 = Date.now();
      const { content, reasoning } = await requestGroqSingle(apiKey, messages, {
        model,
        maxCompletionTokens,
        temperature,
        effort,
      });
      if (content) {
        return { content, reasoning, model, elapsedMs: Date.now() - t0 };
      }
      lastErr = new Error(`Model ${model} returned empty content.`);
    } catch (err) {
      lastErr = err;
      // Stop immediately on invalid API key (401) — retrying other models won't change an invalid key
      if (err.status === 401) throw err;
      console.warn(`Model ${model} failed (${err.status || ""} ${err.message}); trying next fallback...`);
    }
  }

  // Self-healing step: query live /v1/models catalog in case model IDs rotated
  const discovered = await discoverActiveGroqModel(apiKey);
  if (discovered && !uniqueChain.includes(discovered)) {
    const t0 = Date.now();
    const { content, reasoning } = await requestGroqSingle(apiKey, messages, {
      model: discovered,
      maxCompletionTokens: 4096,
      temperature,
      effort: null,
    });
    if (content) {
      return { content, reasoning, model: discovered, elapsedMs: Date.now() - t0 };
    }
  }

  throw lastErr || new Error("All AI models failed to respond.");
}

/* ════════════════════════════════════════
   SMART CONTEXTUAL FOLLOW-UPS
════════════════════════════════════════ */
function buildFollowUps(mode, userMessage) {
  const lower = userMessage.toLowerCase();
  if (mode === "portfolio") {
    return [
      "What tech stack does Bimochan specialize in?",
      "Tell me about JARVIS — The Future and his top projects",
      "How can I hire or contact Bimochan for a project?",
    ];
  }
  if (mode === "code") {
    if (/html|landing|page|ui|css/i.test(lower)) {
      return [
        "Add smooth scroll animations and a dark/light mode toggle",
        "Make it fully responsive for mobile screens",
        "Add an interactive pricing or contact section",
      ];
    }
    return [
      "Add error handling, edge-case checks, and unit tests",
      "Optimize this code for better time & space complexity",
      "Explain how this implementation works step by step",
    ];
  }
  if (mode === "research") {
    return [
      "Summarize the key takeaways in a comparison table",
      "What are the practical implications for developers?",
      "Dive deeper into the technical details",
    ];
  }
  if (mode === "analysis") {
    return [
      "Verify this result with a concrete numerical example",
      "Compare the pros, cons, and trade-offs in a table",
      "Write a clean Python script to simulate this",
    ];
  }
  return [
    "Who is Bimochan Acharya and what has he built?",
    "Build an interactive single-file HTML dashboard",
    "Explain a complex system design topic step by step",
  ];
}

/* ════════════════════════════════════════
   MODE CONFIG
════════════════════════════════════════ */
const MODE_GUIDE = {
  portfolio: {
    temp: 0.3,
    maxTokens: 4096,
    instruction: "Answer accurately and concisely about Bimochan Acharya using ONLY the verified portfolio facts above. Include clickable markdown links to his Projects, Contact page, GitHub, or LinkedIn when helpful.",
  },
  code: {
    temp: 0.2,
    maxTokens: 8192,
    instruction: "Write clean, complete, production-ready code with proper syntax highlighting tags. If building an HTML/CSS/JS interface, output a single self-contained ```html block with modern styling so the user can click ▶ Preview immediately.",
  },
  analysis: {
    temp: 0.25,
    maxTokens: 8192,
    instruction: "Break down the problem methodically step-by-step, verify all math/logic, and present a crisp, structured conclusion using tables or bullet points where helpful.",
  },
  research: {
    temp: 0.3,
    maxTokens: 6144,
    instruction: "Synthesize the attached live data/sources objectively and cite URLs inline as markdown links. Highlight exact figures, dates, and trends clearly.",
  },
  writing: {
    temp: 0.6,
    maxTokens: 6144,
    instruction: "Write with clarity, strong rhythm, and zero generic clichés, matching the user's requested tone and format.",
  },
  general: {
    temp: 0.4,
    maxTokens: 5120,
    instruction: "Provide a direct, well-structured, genuinely helpful response.",
  },
};

/* ════════════════════════════════════════
   MAIN HANDLER
════════════════════════════════════════ */
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status ? res.status(200).end() : ((res.statusCode = 200), res.end());
  }
  if (req.method !== "POST") {
    return sendJSON(res, 405, { status: "error", error: "Method not allowed" });
  }

  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || "unknown";
  if (!rateLimit(ip)) {
    return sendJSON(res, 429, { status: "error", error: "Too many requests. Please wait a moment and try again." });
  }

  let body;
  try {
    body = await parseRequestBody(req);
  } catch {
    return sendJSON(res, 400, { status: "error", error: "Invalid JSON payload." });
  }

  const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
  const requestedMode = typeof body?.mode === "string" ? body.mode.toLowerCase() : "auto";

  const sanitized = rawMessages
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 12_000) }));

  if (sanitized.length === 0) {
    return sendJSON(res, 400, { status: "error", error: "Please enter a message." });
  }

  const lastMsg = sanitized[sanitized.length - 1];
  if (lastMsg.role !== "user") {
    return sendJSON(res, 400, { status: "error", error: "Last message must be from the user." });
  }

  const userMessage = lastMsg.content;
  const history = sanitized.slice(-13, -1).map((m) => ({
    role: m.role,
    content: m.content.slice(0, 4000),
  }));

  if (isClearlyUnsafe(userMessage)) {
    return sendJSON(res, 200, {
      status: "blocked",
      reply: "I can't assist with that request. I'm glad to help with coding, research, analysis, writing, or questions about Bimochan's work.",
      mode: "safety",
      intent: "researchCore",
      usedSearch: false,
      sources: [],
      followUps: buildFollowUps("general", ""),
    });
  }

  const apiKey = cleanEnvKey(process.env.GROQ_API_KEY);
  if (!apiKey) {
    return sendJSON(res, 503, {
      status: "error",
      error: "AI service is missing GROQ_API_KEY in Vercel Environment Variables.",
    });
  }

  try {
    const route = routeQuery(userMessage, requestedMode);
    const guide = MODE_GUIDE[route.mode] || MODE_GUIDE.general;
    const progressLog = [];

    const liveData = await gatherLiveContext(userMessage, route.needsWeb);
    if (liveData.contextText) {
      progressLog.push({ status: "done", message: `Grounded with ${liveData.sources.length || 1} live source(s)` });
    }

    const today = new Date().toISOString().slice(0, 10);
    const dynamicFooter = [
      `Current UTC Date: ${today}.`,
      `Active Specialist Mode (${route.mode}): ${guide.instruction}`,
    ].join(" ");

    const finalUserContent = liveData.contextText
      ? `${userMessage}\n\n---\n[LIVE REAL-TIME DATA & WEB CONTEXT — ${today}]\n${liveData.contextText}\n---\n(Instructions: ${dynamicFooter})`
      : `${userMessage}\n\n[Context: ${dynamicFooter}]`;

    const { content, reasoning, model, elapsedMs } = await callGroqResilient(
      apiKey,
      [{ role: "system", content: STATIC_SYSTEM_PROMPT }, ...history, { role: "user", content: finalUserContent }],
      {
        preferFast: route.useFastModel,
        maxCompletionTokens: guide.maxTokens,
        temperature: guide.temp,
        effort: route.effort,
      }
    );

    progressLog.push({ status: "done", message: `Completed in ${(elapsedMs / 1000).toFixed(1)}s` });

    const intentMap = {
      code: "codeCore",
      writing: "writeCore",
      analysis: "dataCore",
      research: "researchCore",
      portfolio: "stratCore",
      general: "researchCore",
    };

    return sendJSON(res, 200, {
      status: "success",
      reply: content,
      reasoning: reasoning || null,
      elapsedMs,
      mode: route.mode,
      effort: route.effort,
      intent: intentMap[route.mode] || "researchCore",
      usedSearch: Boolean(liveData.contextText),
      sources: liveData.sources,
      followUps: buildFollowUps(route.mode, userMessage),
      model,
      progressLog,
    });
  } catch (err) {
    console.error("CHAT HANDLER ERROR:", err.status, err.code, err.message);
    const status = err?.status === 429 ? 429 : err?.status === 401 ? 401 : 500;
    let friendly = "Temporary AI service interruption. Please click Retry in a moment.";
    if (status === 429) {
      friendly = "Rate limit reached on the AI model — please wait a few seconds and click Retry.";
    } else if (status === 401) {
      friendly = "The GROQ_API_KEY configured in Vercel is invalid or expired. Please update GROQ_API_KEY in Vercel → Settings → Environment Variables and redeploy.";
    }
    return sendJSON(res, status, {
      status: "error",
      error: friendly,
      reply: friendly,
    });
  }
}
