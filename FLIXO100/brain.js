/**
 * FLIXO shared AI brain — OpenAI Responses API adapter.
 * Keep API credentials in Cloudflare Worker secrets, never in browser code or Git.
 *
 * Results follow the ADR-0003 provider envelope: every return carries `ok`,
 * `status`, `externalActionTaken: false`, and `error` when `ok` is false.
 */
const DIVISIONS = [
  "video and animation", "sales and customer acquisition",
  "graphic design and advertising", "social media and publishing",
  "e-commerce and online stores", "writing and documentation",
  "translation and localization", "education and learning",
  "audio and voice services", "websites, analytics and operations"
];
const MAX_TASK_CHARS = 8000;
const MAX_ERROR_CHARS = 1000;
const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 120000;
const REQUIRED_CONFIG_KEYS = ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"];

export const BRAIN_ADAPTER_ID = "flixo-brain-openai";

function missingConfigKeys(env) {
  return REQUIRED_CONFIG_KEYS.filter((key) => {
    const value = env?.[key];
    return typeof value !== "string" || !value.trim();
  });
}

/** Configuration health without revealing any values. */
export function health({ env } = {}) {
  const missing = missingConfigKeys(env);
  return { configured: missing.length === 0, missing };
}

/** Adapter description (ADR-0003); never includes secrets. */
export function describe() {
  return {
    id: BRAIN_ADAPTER_ID,
    kind: "text",
    capabilities: ["text_plan", "json_output", "timeout", "human_approval_required"]
  };
}

/**
 * Resolve provider settings from an injected env object.
 * Kept separate from think() so callers and tests can inspect configuration
 * without contacting the provider.
 */
export function resolveModelConfig(env) {
  const missing = missingConfigKeys(env);
  if (missing.length) {
    return {
      ok: false,
      status: "provider_not_configured",
      missing,
      error: "Configure provider settings as runtime secrets.",
      externalActionTaken: false
    };
  }
  return {
    ok: true,
    config: {
      url: env.FLIXO_AI_API_URL.trim(),
      apiKey: env.FLIXO_AI_API_KEY.trim(),
      model: env.FLIXO_AI_MODEL.trim()
    }
  };
}

export function buildBrainMessages(task, language = "ru") {
  if (typeof task !== "string" || !task.trim()) throw new Error("A non-empty task description is required.");
  if (task.length > MAX_TASK_CHARS) throw new Error(`Task is too long; maximum is ${MAX_TASK_CHARS} characters.`);
  const system = [
    "You are the shared planning brain for FLIXO, a global digital-services workbench.",
    "Choose the best lawful, non-harmful specialist division.",
    `Existing divisions: ${DIVISIONS.join("; ")}.`,
    "Return concise JSON with keys: language, opportunity, customer, deliverable, recommendedDivision, specialistRoles (array), steps (array), estimatedEffort, risks (array), humanApprovalRequired, revenueModel, nextAction, youtubePlan (object or null).",
    "For MINIJOY and YouTube tasks, include audience fit, episode titles, description, thumbnail brief, Shorts ideas and a realistic calendar. Keep children’s content age-appropriate and mention the Made for Kids designation when applicable.",
    "Only draft plans and content. Never publish, message customers, spend money, transfer funds, or claim earnings or customers without evidence.",
    "Never ask for passwords, card details, CVV, PINs, private keys, or one-time codes.",
    "Flag expert review for regulated or high-risk topics. Use the requested response language."
  ].join(" ");
  return [
    { role: "system", content: system },
    { role: "user", content: `Response language: ${language}.\nTask/opportunity:\n${task.trim()}` }
  ];
}

function extractOutputText(data) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  const parts = [];
  for (const item of data?.output || []) {
    for (const content of item?.content || []) {
      if (content?.type === "output_text" && typeof content.text === "string") parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

function redactError(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) out = out.split(secret).join("[REDACTED]");
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .slice(0, MAX_ERROR_CHARS);
}

function failure(status, error, { secrets = [], ...extra } = {}) {
  return { ok: false, status, error: redactError(error, secrets), externalActionTaken: false, ...extra };
}

function resolveTimeoutMs(value) {
  const configured = Number(value);
  return Number.isFinite(configured) && configured >= MIN_TIMEOUT_MS && configured <= MAX_TIMEOUT_MS
    ? configured
    : DEFAULT_TIMEOUT_MS;
}

/**
 * Call the configured model provider.
 * `deps.fetch`, `deps.signal` and `deps.timeoutMs` may be injected for tests or
 * alternate runtimes. The timeout defaults to 30s and is bounded to 0.1–120s.
 */
export async function think(task, env, language = "ru", deps = {}) {
  const resolved = resolveModelConfig(env);
  if (!resolved.ok) return resolved;
  const { config } = resolved;
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return failure("provider_error", "No fetch implementation is available.");
  }
  const messages = buildBrainMessages(task, language);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, resolveTimeoutMs(deps.timeoutMs ?? env.FLIXO_AI_TIMEOUT_MS));

  const externalSignal = deps.signal;
  const abortFromCaller = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", abortFromCaller, { once: true });
  }

  let response;
  try {
    response = await fetchImpl(config.url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.model,
        input: messages,
        text: { format: { type: "json_object" } },
        temperature: 0.3
      }),
      signal: controller.signal
    });
  } catch (error) {
    if (controller.signal.aborted) {
      return failure("timeout", timedOut ? "Provider request timed out." : "Provider request was aborted.");
    }
    return failure("provider_error", error?.message || "Provider request failed.", { secrets: [config.apiKey] });
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener?.("abort", abortFromCaller);
  }

  if (!response.ok) {
    const body = await response.text();
    const status = response.status === 429 ? "rate_limited" : "provider_error";
    return failure(status, body, { secrets: [config.apiKey], httpStatus: response.status });
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return failure("invalid_provider_response", "Provider returned malformed JSON.");
  }

  const raw = extractOutputText(data);
  if (!raw) return failure("empty_response", "Provider returned an empty response.");
  try {
    return { ok: true, status: "plan_ready_for_review", plan: JSON.parse(raw), externalActionTaken: false, requiresHumanApproval: true };
  } catch {
    return { ok: true, status: "text_plan_ready_for_review", planText: raw, externalActionTaken: false, requiresHumanApproval: true };
  }
}

/** ADR-0003 text-adapter surface around think(). */
export const brainAdapter = Object.freeze({
  id: BRAIN_ADAPTER_ID,
  kind: "text",
  requiredConfig: Object.freeze([...REQUIRED_CONFIG_KEYS]),
  describe,
  health,
  generate({ task, language = "ru", env, signal, fetch: fetchImpl, params } = {}) {
    return think(task, env, language, {
      fetch: fetchImpl,
      signal,
      timeoutMs: params?.timeoutMs
    });
  }
});

export const FLIXO_DIVISIONS = DIVISIONS;
