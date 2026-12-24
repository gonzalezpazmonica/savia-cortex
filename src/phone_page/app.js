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

// Over HTTPS the phone must be paired: it keeps a signing key that no script can read out, and
// signs with it to open a session and for every decision.
const paired = location.protocol === "https:";
let device = null;

async function store(mode, work) {
  const db = await new Promise((done, fail) => {
    const req = indexedDB.open("memoria", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("device");
    req.onsuccess = () => done(req.result);
    req.onerror = () => fail(req.error);
  });
  return new Promise((done, fail) => {
    const req = work(db.transaction("device", mode).objectStore("device"));
    req.onsuccess = () => done(req.result);
    req.onerror = () => fail(req.error);
  });
}

const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const sha256 = bytes => crypto.subtle.digest("SHA-256", bytes);
// Kept in step with `message` in src/phone.ts.
const signed = async (key, parts) => base64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key,
  new TextEncoder().encode(["cortex-phone-v1", ...parts].join("\n"))));
const nonce = async () => (await call("/api/nonce", { device_id: device.id })).nonce;

async function openSession() {
  const once = await nonce();
  await call("/api/session", { device_id: device.id, nonce: once, signature: await signed(device.privateKey, ["session", device.id, once]) });
}

// A session that ended is opened again with the key: nothing more is asked of the person.
async function authed(path, body) {
  try {
    return await call(path, body && await body());
  } catch (error) {
    if (!paired || error.code !== "NO_SESSION") throw error;
    await openSession();
    return call(path, body && await body());
  }
}

// What the screen says when the computer does not accept this phone.
function turnedAway(code) {
  if (code === "PENDING") waiting();
  else if (["REVOKED", "EXPIRED", "UNKNOWN_DEVICE"].includes(code)) gone();
  else return false;
  return true;
}

const PAIR_PROBLEMS = {
  BAD_CODE: "Ese código no sirve. Pide otro en el ordenador.",
  TOO_MANY: "Demasiados intentos. Espera un minuto y pide un código nuevo en el ordenador.",
  TOO_MANY_DEVICES: "Ya hay cinco móviles. Quita uno en el ordenador.",
  INVALID_INPUT: "Revisa el nombre del móvil.",
};

function pairing(problem) {
  const code = el("input", { name: "code", autocomplete: "off", autocapitalize: "characters", spellcheck: "false" });
  const name = el("input", { name: "name", autocomplete: "off", maxlength: "40", value: "Mi móvil" });
  show("Emparejar este móvil", [
    problem ? el("p", { class: "question" }, problem) : null,
    el("p", null, "Escribe el código que aparece en el ordenador."),
    el("label", null, "Código", code),
    el("label", null, "Nombre de este móvil", name),
  ], [button("Emparejar", () => pair(code.value, name.value))]);
  if (problem) say(problem);
}

async function pair(typed, name) {
  busy = true;
  try {
    const code = typed.replace(/[\s-]/g, "").toUpperCase();
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const spki = await crypto.subtle.exportKey("spki", keys.publicKey);
    const public_key = base64(spki);
    const reply = await call("/api/pair", { code, name, public_key, signature: await signed(keys.privateKey, ["pair", code, public_key]) });
    // Worked out here from this phone's own key, not taken from the answer.
    const fingerprint = hex(await sha256(spki)).slice(0, 12).toUpperCase().match(/.{4}/g).join(" ");
    device = { id: reply.device_id, privateKey: keys.privateKey, fingerprint };
    await store("readwrite", kept => kept.put(device, "device"));
  } catch (error) {
    busy = false;
    return pairing(PAIR_PROBLEMS[error.code] || "No se ha podido emparejar. Comprueba que el ordenador está encendido.");
  }
  busy = false;
  waiting();
}

function waiting() {
  show("Falta confirmarlo en el ordenador", [
    el("p", null, "En el ordenador tiene que salir esta misma huella:"),
    el("p", { class: "print" }, device.fingerprint),
  ], [button("Ya lo he confirmado", () => load(true))]);
  say("Falta confirmarlo en el ordenador.");
}

function gone() {
  items = [];
  show("Este móvil ya no está autorizado",
    [el("p", null, "Si quieres usarlo otra vez, empareja de nuevo con un código del ordenador.")],
    [button("Emparejar de nuevo", forget)]);
  say("Este móvil ya no está autorizado.");
}

async function forget() {
  await store("readwrite", kept => kept.delete("device"));
  device = null;
  pairing();
}

async function load(announce) {
  try {
    if (paired) {
      device = await store("readonly", kept => kept.get("device"));
      if (!device) return pairing();
    }
    items = (await authed("/api/pending")).pending;
  } catch (error) {
    if (turnedAway(error.code)) return;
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
  try { await authed("/api/demo/next", () => ({})); } catch { /* the list below shows what there is */ }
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
    const payload_hash = hex(await sha256(new TextEncoder().encode(item.payload)));
    await authed("/api/decide", async () => {
      if (!paired) return { id: item.id, action, payload_hash };
      // Asked for now, at the confirmation, so reading time never counts against it.
      const once = await nonce();
      return { id: item.id, action, payload_hash, nonce: once,
        signature: await signed(device.privateKey, [action, item.id, payload_hash, device.id, once]) };
    });
  } catch (error) {
    busy = false;
    if (!error.code) return confirmStep(item, action, WORDS[action].unknown);
    if (turnedAway(error.code)) return;
    // Not a refusal of the proposal: the same press can work a little later.
    if (["TOO_MANY", "BAD_NONCE", "NO_SESSION"].includes(error.code))
      return confirmStep(item, action, "Ahora no se ha podido. Espera un momento y vuelve a pulsar.");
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
