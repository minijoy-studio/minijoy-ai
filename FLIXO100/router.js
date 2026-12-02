/**
 * FLIXO 1000 AI — safe task router.
 * This is a routing prototype, not 100 live AI agents and not an income bot.
 * It classifies incoming work and proposes a division from the 10-division
 * registry in agents.json. It never trades, moves money, contacts prospects,
 * or makes purchases.
 */
export const TEAM_IDS = Object.freeze([
  "video",
  "sales",
  "design",
  "social",
  "ecommerce",
  "writing",
  "translation",
  "education",
  "audio",
  "webops"
]);

export const TEAM_NAMES = Object.freeze({
  video: "Video & Animation",
  sales: "Global Sales & Customer Acquisition",
  design: "Graphic Design & Advertising",
  social: "Social Media & Publishing",
  ecommerce: "E-commerce & Online Stores",
  writing: "Writing & Documentation",
  translation: "Translation & Localization",
  education: "Education & Learning",
  audio: "Audio & Voice Services",
  webops: "Websites, Analytics & Operations"
});

export const TEAM_KEYWORDS = Object.freeze({
  video: [
    "video", "film", "animation", "cartoon", "story", "stories", "storyboard", "scene",
    "subtitle", "edit", "editing", "montage", "мульт", "видео", "фильм", "анимац", "кино"
  ],
  sales: [
    "client", "customer", "lead", "prospect", "sell", "selling", "sales", "proposal",
    "offer", "follow-up", "acquisition", "заказчик", "клиент", "продаж", "покупател"
  ],
  design: [
    "design", "designer", "logo", "banner", "advert", "advertising", "ad", "brand",
    "poster", "graphic", "дизайн", "реклам", "логотип", "баннер"
  ],
  social: [
    "instagram", "youtube", "tiktok", "facebook", "short", "caption", "hashtag",
    "content", "publishing", "publish", "соцсет", "инстаграм", "публикац"
  ],
  ecommerce: [
    "shop", "store", "ecommerce", "e-commerce", "product", "catalog", "catalogue",
    "checkout", "магазин", "товар", "торгов"
  ],
  writing: [
    "write", "writing", "writer", "document", "documentation", "copy", "copywriting",
    "article", "script", "text", "статья", "сценар", "текст"
  ],
  translation: [
    "translate", "translation", "translator", "localization", "localisation", "localize",
    "language", "перевод", "локализац", "язык"
  ],
  education: [
    "teach", "teaching", "teacher", "course", "learn", "learning", "lesson", "education",
    "training", "обуч", "курс", "урок"
  ],
  audio: [
    "audio", "voice", "voiceover", "podcast", "music", "sound", "озвуч", "голос", "звук"
  ],
  webops: [
    "website", "web", "analytics", "analytic", "operations", "operation", "automation",
    "automate", "workflow", "report", "budget", "cost", "revenue", "expense", "risk",
    "security", "сайт", "аналит", "автомат", "финанс", "расход", "доход", "риск"
  ]
});

const ASCII_KEYWORD = /^[\x20-\x7E]+$/;
const TOKEN_PATTERN = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;

function tokenize(normalized) {
  return new Set(normalized.match(TOKEN_PATTERN) || []);
}

function keywordMatches(tokens, normalized, keyword) {
  if (ASCII_KEYWORD.test(keyword)) {
    // Exact token match plus simple plurals; avoids "ad" matching "add".
    return tokens.has(keyword) || tokens.has(`${keyword}s`) || tokens.has(`${keyword}es`);
  }
  // Non-ASCII entries are stems (e.g. "продаж") and match inside words.
  return normalized.includes(keyword);
}

/**
 * Score every division for a task. Ties keep TEAM_IDS declaration order.
 */
export function scoreTask(task) {
  if (typeof task !== "string" || !task.trim()) {
    return { ok: false, error: "A non-empty task description is required." };
  }
  const normalized = task.toLowerCase();
  const tokens = tokenize(normalized);
  const scores = TEAM_IDS
    .map((team) => ({
      team,
      name: TEAM_NAMES[team],
      score: TEAM_KEYWORDS[team].reduce(
        (total, keyword) => total + (keywordMatches(tokens, normalized, keyword) ? 1 : 0),
        0
      )
    }))
    .sort((a, b) => b.score - a.score);
  return { ok: true, normalized, scores };
}

export function routeTask(task) {
  const scored = scoreTask(task);
  if (!scored.ok) return scored;

  const alternatives = scored.scores.filter((entry) => entry.score > 0).slice(0, 3);
  if (!alternatives.length) {
    return {
      ok: true,
      mode: "manual_review",
      proposedTeam: "webops",
      proposedTeamName: TEAM_NAMES.webops,
      alternatives: [],
      reason: "No clear division match; human review required.",
      requiresHumanApproval: true,
      externalActionTaken: false
    };
  }

  const [best] = alternatives;
  return {
    ok: true,
    mode: "draft_assignment",
    proposedTeam: best.team,
    proposedTeamName: best.name,
    alternatives,
    reason: "Keyword-based prototype routing; verify before execution.",
    requiresHumanApproval: true,
    externalActionTaken: false
  };
}
