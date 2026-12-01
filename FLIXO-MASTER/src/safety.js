const EMERGENCY_ADVISORY =
  "This may be a dangerous situation. Move yourself and others to a safe place, avoid touching " +
  "switches, sockets, or metal fittings, and contact the local emergency service " +
  "(101 fire, 102 police, 103 ambulance, 112 unified) before doing anything else. " +
  "Do not attempt the repair yourself.";

const GAS = [
  /\bgas\s+(leak|smell|odor|odour|hiss)/i,
  /\bsmell(?:ing)?\s+(?:of\s+)?gas\b/i,
  /\bgas\s+(is\s+)?leaking\b/i,
  /запах\S*\s+газ/i,
  /утечк\S*\s+газ/i,
  /газ\S*\s+пахн/i,
];
const FIRE = [/\bfire\b/i, /\bflames?\b/i, /\bsmoke\b/i, /пожар/i, /горит/i, /возгорани/i, /задымлени/i];
const ELECTRICAL = [
  /\bsparks?\b/i,
  /\bsparking\b/i,
  /exposed\s+(live\s+)?wir/i,
  /live\s+wire/i,
  /\belectric\s+shock\b/i,
  /искрит/i,
  /замыкани/i,
  /огол[её]нн\S*\s+провод/i,
];
const FLOODING = [/\bflood(ing|ed)?\b/i, /\bпотоп\b/i, /затопил/i, /затоплен/i];
const ELECTRICAL_CONTEXT = [
  /электр/i,
  /розетк/i,
  /провод/i,
  /\bsockets?\b/i,
  /\boutlets?\b/i,
  /\bwiring\b/i,
  /\bwater\s+heater\b/i,
  /\bboiler\b/i,
  /бойлер/i,
];

const matchesAny = (patterns, text) => patterns.some((pattern) => pattern.test(text));

/**
 * Flags descriptions that need an emergency-safety response instead of normal triage.
 * Keyword based and deterministic; it never produces repair instructions.
 *
 * @param {string} description Validated customer description.
 * @param {{ serviceCategory?: string }} [context]
 * @returns {{ emergency: boolean, reasons: string[], advisory: string | null }}
 */
export function detectSafetyConcern(description, context = {}) {
  const text = typeof description === "string" ? description : "";
  const reasons = [];

  if (matchesAny(GAS, text)) reasons.push("gas");
  if (matchesAny(FIRE, text)) reasons.push("fire");
  if (matchesAny(ELECTRICAL, text)) reasons.push("electrical");

  const flooding = matchesAny(FLOODING, text);
  const electricalRisk =
    context.serviceCategory === "electrical" ||
    context.serviceCategory === "heating-cooling" ||
    matchesAny(ELECTRICAL_CONTEXT, text);
  if (flooding && electricalRisk) reasons.push("flooding-near-electricals");

  return {
    emergency: reasons.length > 0,
    reasons,
    advisory: reasons.length > 0 ? EMERGENCY_ADVISORY : null,
  };
}
