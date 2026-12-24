"use strict";
// Text from a proposal is only ever written as text. The string received is the one drawn and the
// one hashed: it is not fetched again between showing it and deciding.
const app = document.getElementById("app");
let items = [], shownAt = 0, busy = false;

function el(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {}))
    name === "onclick" ? node.addEventListener("click", value) : node.setAttribute(name, value);
  node.append(...kids.filter(Boolean));
  return node;
}
// A second tap right after the screen changes belongs to the screen before it.
const button = (label, action, cls) => el("button", { type: "button", ...(cls ? { class: cls } : {}),
  onclick: () => { if (!busy && performance.now() - shownAt >= 400) action(); } }, label);
const say = text => { document.getElementById("say").textContent = text; };

function show(title, content, actions) {
  const h1 = el("h1", { tabindex: "-1" }, title);
  say("");
  app.replaceChildren(h1, ...content.filter(Boolean), ...(actions.length ? [el("div", { class: "actions" }, ...actions)] : []));
  scrollTo(0, 0);
  h1.focus({ preventScroll: true });
  shownAt = performance.now();
}

// Invisible and direction-changing characters are drawn as marks, so they can be seen.
const visible = text => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu,
  c => c === "\n" ? c : "[U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0") + "]");

const date = iso => new Date(iso).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
const moment = iso => date(iso) + " a las " + new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });

async function call(path, body) {
  const reply = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await reply.json();
  if (!reply.ok) throw Object.assign(new Error("refused"), { code: data.error });
  return data;
}

async function load(announce) {
  try {
    items = (await call("/api/pending")).pending;
  } catch {
    show("No se puede abrir tu memoria", [el("p", null, "No hay respuesta del ordenador. Comprueba que está encendido y conectado.")],
      [button("Volver a probar", () => load(true))]);
    say("No se puede abrir tu memoria.");
    return;
  }
  list();
  if (announce) say(items.length ? items.length + " por revisar." : "No queda nada por revisar.");
}

function list() {
  if (!items.length) return empty("No queda nada por revisar", []);
  show(items.length + " por revisar", items.map(item => button(visible(JSON.parse(item.payload).text), () => detail(item), "item")), []);
}

function empty(title, content) {
  show(title, content, [button("Poner otra propuesta inventada", another, "plain")]);
}

async function another() {
  busy = true;
  try { await call("/api/demo/next", {}); } catch { /* the list below shows what there is */ }
  busy = false;
  await load(true);
}

function proposal(item) {
  const data = JSON.parse(item.payload);
  const card = (title, ...kids) => el("section", { class: "card" }, el("h2", null, title), ...kids);
  return [
    card("Texto propuesto", el("p", { class: "what" }, visible(data.text))),
    card("Lo propone", el("p", null, "Tu asistente")),
    card("Dice que lo sacó de", el("p", null, visible(data.provenance.source_ref) + ", " + date(data.provenance.observed_at))),
    card("Cuándo", el("p", null, "Propuesto el " + moment(item.proposed_at) + ". Caduca el " + date(item.expires_at) + ".")),
  ];
}

function detail(item) {
  show("Por revisar", proposal(item), [
    button("Descartar", () => confirmStep(item, "reject"), "plain"),
    button("Guardar", () => confirmStep(item, "approve")),
    button("Volver", list, "plain"),
  ]);
}

const WORDS = {
  approve: { question: "¿Guardar esto en tu memoria?", yes: "Sí, guardar", done: "Guardado",
    unknown: "No se sabe si se ha guardado: el ordenador no ha contestado. Puedes volver a pulsar." },
  reject: { question: "¿Descartar? El texto se borra y no se puede recuperar", yes: "Sí, descartar", done: "Descartado",
    unknown: "No se sabe si se ha descartado: el ordenador no ha contestado. Puedes volver a pulsar." },
};

function confirmStep(item, action, problem) {
  const words = WORDS[action];
  show(words.question, [problem ? el("p", { class: "question" }, problem) : null, ...proposal(item)], [
    button(words.yes, () => decide(item, action)),
    button("No, volver", () => detail(item), "plain"),
  ]);
  if (problem) say(problem);
}

async function decide(item, action) {
  busy = true;
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(item.payload));
    const payload_hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    await call("/api/decide", { id: item.id, action, payload_hash });
  } catch (error) {
    busy = false;
    if (!error.code) return confirmStep(item, action, WORDS[action].unknown);
    const why = error.code === "CHANGED" ? "El texto ha cambiado desde que lo viste." :
      error.code === "NOT_PENDING" || error.code === "NOT_FOUND" ? "Esta propuesta ya no está por revisar." :
      "El ordenador no ha aceptado la petición.";
    show("No se ha hecho nada", [el("p", null, why)], [button("Ver lo que hay", () => load(true))]);
    say("No se ha hecho nada. " + why);
    return;
  }
  busy = false;
  items = items.filter(other => other.id !== item.id);
  const rest = items.length ? items.length + " por revisar" : "No queda nada por revisar";
  show(WORDS[action].done, [el("p", null, rest)], [items.length ? button("Seguir", list) : button("Poner otra propuesta inventada", another, "plain")]);
  say(WORDS[action].done + ". " + rest + ".");
}

// Coming back to the page from the home screen shows what is pending now, unless a proposal is open.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && app.textContent.includes("No queda nada por revisar")) load(true);
});

load(false);
