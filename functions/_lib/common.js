// Utility condivise: token firmati (HMAC-SHA256), ruoli e limite tentativi.
// Richiede la variabile segreta AUTH_SECRET su Cloudflare Pages.
const enc = new TextEncoder();
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hmacKey = (env) => crypto.subtle.importKey("raw", enc.encode(env.AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

export async function signToken(env, role, ttlSec) {
  const exp = Date.now() + ttlSec * 1000;
  const payload = toB64(enc.encode(JSON.stringify({ role, exp })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(payload));
  return { token: payload + "." + toB64(sig), exp };
}

// Ritorna "client" | "owner" | "dev" oppure null se il token manca, è falso o scaduto.
export async function getRole(request, env) {
  if (!env.AUTH_SECRET) return null;
  const h = request.headers.get("Authorization") || "";
  const [payload, sig] = (h.startsWith("Bearer ") ? h.slice(7) : "").split(".");
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), fromB64(sig), enc.encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64(payload)));
    return data.exp > Date.now() ? data.role : null;
  } catch (e) { return null; }
}

export const isOwner = (role) => role === "owner" || role === "dev";

export function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}

const rlKey = (request, bucket) => "rl:" + bucket + ":" + (request.headers.get("CF-Connecting-IP") || "x");
export async function limited(kv, request, bucket, max) {
  return (parseInt(await kv.get(rlKey(request, bucket)), 10) || 0) >= max;
}
export async function bump(kv, request, bucket, ttlSec) {
  const k = rlKey(request, bucket);
  const n = (parseInt(await kv.get(k), 10) || 0) + 1;
  await kv.put(k, String(n), { expirationTtl: Math.max(60, ttlSec) });
}

// Minuti mancanti all'appuntamento, in ora di Roma.
// Scarto di Roma rispetto a UTC in minuti nell'istante dato: 60 con l'ora solare, 120 con l'ora legale.
const ROME_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function romeOffset(ms) {
  const p = ROME_FMT.formatToParts(new Date(ms));
  const g = (t) => +p.find((x) => x.type === t).value;
  return (Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - Math.floor(ms / 60000) * 60000) / 60000;
}

// Minuti reali che mancano a un appuntamento (data e ora di Roma), corretti anche attraverso il cambio ora legale/solare.
export function minutesUntil(date, time) {
  const [y, m, d] = date.split("-").map(Number), [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let at = wall - romeOffset(wall) * 60000;
  at = wall - romeOffset(at) * 60000;
  return Math.ceil((at - Date.now()) / 60000);
}

export function phoneKey(p) {
  let d = String(p || "").replace(/[^\d]/g, "");
  if (d.startsWith("0039")) d = d.slice(4);
  else if (d.startsWith("39") && d.length > 10) d = d.slice(2);
  return d;
}

// ---- Utilità aggiunte nella v2.14 ----
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Legge il corpo JSON senza lanciare errori: ritorna null se manca o non è valido.
export async function readJson(request) {
  try { return await request.json(); } catch (e) { return null; }
}

export async function readList(kv, key) {
  const d = await kv.get(key, { type: "json" });
  return Array.isArray(d) ? d : [];
}

// Modifica un elenco in KV in modo "sicuro": rilegge, applica fn, salva e verifica che la
// modifica sia rimasta (se un'altra richiesta ha scritto nello stesso istante, riprova).
// fn(lista) ritorna la nuova lista, oppure null se non c'è nulla da cambiare.
export async function updateList(kv, key, fn) {
  for (let i = 0; i < 4; i++) {
    const cur = await readList(kv, key);
    const next = fn(cur);
    if (next === null || next === undefined) return { changed: false, list: cur };
    const body = JSON.stringify(next);
    await kv.put(key, body);
    await sleep(40);
    const check = await readList(kv, key);
    if (JSON.stringify(check) === body) return { changed: true, list: check };
    await sleep(30 + Math.random() * 120);
  }
  return { changed: false, failed: true, list: await readList(kv, key) };
}

// "Luca Bianchi" -> "Luca B." (chi cerca un numero non vede il nome completo di altri)
export function maskName(n) {
  const p = String(n || "").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return "";
  return p.length === 1 ? p[0] : p[0] + " " + p[1][0].toUpperCase() + ".";
}

// Risposta di errore generica: il dettaglio resta nei log di Cloudflare, non va al browser.
export function serverError(err) {
  console.error(err);
  return json({ error: "Errore interno, riprova tra poco." }, 500);
}
