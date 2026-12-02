const TOKEN_KEY = "flixo-studio-token";
const state = { capabilities: null, planId: null, plan: null };

const byId = id => document.getElementById(id);
const ui = {
  form: byId("plan-form"),
  title: byId("title"),
  premise: byId("premise"),
  genre: byId("genre"),
  duration: byId("duration"),
  sceneSeconds: byId("scene-seconds"),
  apiToken: byId("api-token"),
  connect: byId("connect"),
  characters: byId("characters"),
  addCharacter: byId("add-character"),
  characterTemplate: byId("character-row"),
  status: byId("status"),
  planOutput: byId("plan-output"),
  promptPanel: byId("prompt-panel"),
  promptOutput: byId("prompt-output"),
  modeBadge: byId("mode-badge"),
  submit: byId("create-plan")
};

function setStatus(message, tone = "info") {
  ui.status.textContent = message;
  ui.status.dataset.tone = tone;
}

function token() {
  return ui.apiToken.value.trim();
}

function authHeaders() {
  const value = token();
  return value ? { authorization: `Bearer ${value}` } : {};
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), ...authHeaders() }
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // A non-JSON error body falls through to the status-based message.
  }
  if (!response.ok || data.ok === false) {
    const error = new Error(data.error || `Request failed with status ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function describeError(error) {
  if (error.status === 401) {
    return "API token required or invalid. Enter it above and press Connect.";
  }
  if (error.status === 429) {
    return "Too many requests. Wait a moment and try again.";
  }
  return error.message;
}

function readStoredToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function storeToken(value) {
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage may be disabled; the token still works for this page session.
  }
}

function option(value, label) {
  const node = document.createElement("option");
  node.value = String(value);
  node.textContent = label;
  return node;
}

function formatClock(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function addCharacterRow() {
  if (ui.characters.children.length >= 20) {
    setStatus("A plan can include at most 20 characters.", "error");
    return;
  }
  const fragment = ui.characterTemplate.content.cloneNode(true);
  const row = fragment.querySelector(".character-row");
  row.querySelector(".remove-character").addEventListener("click", () => row.remove());
  ui.characters.append(fragment);
}

function readCharacters() {
  return [...ui.characters.querySelectorAll(".character-row")]
    .map(row => ({
      name: row.querySelector(".character-name").value.trim(),
      description: row.querySelector(".character-description").value.trim()
    }))
    .filter(character => character.name || character.description);
}

function readBrief() {
  const characters = readCharacters();
  if (characters.some(character => !character.name || !character.description)) {
    throw new Error("Each character needs both a name and a description.");
  }
  return {
    title: ui.title.value.trim(),
    premise: ui.premise.value.trim(),
    genre: ui.genre.value,
    durationMinutes: Number(ui.duration.value),
    sceneSeconds: Number(ui.sceneSeconds.value),
    characters
  };
}

function sceneButton(scene) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button tiny";
  button.textContent = "Prompt";
  button.addEventListener("click", () => showPrompt(scene.number));
  return button;
}

function renderPlan(plan) {
  const wrapper = document.createElement("div");
  wrapper.className = "plan";

  const heading = document.createElement("h3");
  heading.textContent = plan.title;
  wrapper.append(heading);

  const meta = document.createElement("p");
  meta.className = "plan-meta";
  meta.textContent = `${plan.genre} · ${plan.durationMinutes} min · ${plan.sceneCount} scenes · ${plan.characters.length} characters`;
  wrapper.append(meta);

  const acts = document.createElement("ul");
  acts.className = "acts";
  for (const act of plan.acts) {
    const count = plan.scenes.filter(scene => scene.actId === act.id).length;
    const item = document.createElement("li");
    item.textContent = `${act.name}: ${count} scene${count === 1 ? "" : "s"}`;
    acts.append(item);
  }
  wrapper.append(acts);

  const shown = plan.scenes.slice(0, 12);
  const table = document.createElement("table");
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of ["#", "Act", "Start", "Length", ""]) {
    const cell = document.createElement("th");
    cell.textContent = label;
    headRow.append(cell);
  }
  head.append(headRow);
  table.append(head);

  const body = document.createElement("tbody");
  for (const scene of shown) {
    const row = document.createElement("tr");
    for (const value of [scene.number, scene.actName, formatClock(scene.startSeconds), `${scene.durationSeconds}s`]) {
      const cell = document.createElement("td");
      cell.textContent = String(value);
      row.append(cell);
    }
    const actionCell = document.createElement("td");
    actionCell.append(sceneButton(scene));
    row.append(actionCell);
    body.append(row);
  }
  table.append(body);
  wrapper.append(table);

  if (plan.scenes.length > shown.length) {
    const note = document.createElement("p");
    note.className = "fine-print";
    note.textContent = `Showing ${shown.length} of ${plan.sceneCount} scenes. Every scene prompt is available through the API.`;
    wrapper.append(note);
  }

  ui.planOutput.replaceChildren(wrapper);
}

async function showPrompt(sceneNumber) {
  if (!state.planId) return;
  try {
    setStatus(`Building prompt for scene ${sceneNumber}…`);
    const data = await api(`/api/studio/plans/${state.planId}/scenes/${sceneNumber}/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    ui.promptOutput.textContent = data.prompt;
    ui.promptPanel.hidden = false;
    ui.promptPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    setStatus(`Prompt ready for scene ${sceneNumber}.`, "success");
  } catch (error) {
    setStatus(describeError(error), "error");
  }
}

ui.form.addEventListener("submit", async event => {
  event.preventDefault();
  ui.submit.disabled = true;
  try {
    const brief = readBrief();
    setStatus("Creating production plan…");
    const data = await api("/api/studio/plans", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(brief)
    });
    state.planId = data.planId;
    state.plan = data.plan;
    renderPlan(data.plan);
    setStatus(`Plan created: ${data.plan.sceneCount} scenes across ${data.plan.acts.length} acts.`, "success");
  } catch (error) {
    setStatus(describeError(error), "error");
  } finally {
    ui.submit.disabled = false;
  }
});

ui.addCharacter.addEventListener("click", addCharacterRow);

async function loadCapabilities() {
  try {
    const capabilities = await api("/api/studio/capabilities");
    state.capabilities = capabilities;
    ui.genre.replaceChildren();
    ui.duration.replaceChildren();
    for (const genre of capabilities.suggestedGenres) {
      ui.genre.append(option(genre, genre));
    }
    for (const minutes of capabilities.durations) {
      ui.duration.append(option(minutes, `${minutes}-minute film`));
    }
    ui.duration.value = String(capabilities.durations[0]);
    ui.sceneSeconds.min = String(capabilities.sceneSeconds.min);
    ui.sceneSeconds.max = String(capabilities.sceneSeconds.max);
    ui.sceneSeconds.value = String(capabilities.sceneSeconds.default);
    ui.modeBadge.textContent = `Planning only · v${capabilities.version}`;
    setStatus("Studio ready. Fill in the brief and create a plan.");
  } catch (error) {
    ui.modeBadge.textContent = error.status === 401 ? "Token required" : "API unavailable";
    setStatus(describeError(error), "error");
  }
}

ui.connect.addEventListener("click", () => {
  storeToken(token());
  loadCapabilities();
});

ui.apiToken.addEventListener("change", () => storeToken(token()));

ui.apiToken.value = readStoredToken();
loadCapabilities();
