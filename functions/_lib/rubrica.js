// Rubrica permanente (chiave KV "contacts"): sopravvive alla cancellazione delle prenotazioni.
// I contatti NON scadono mai: si tolgono solo se il titolare li elimina (o su richiesta del cliente).
// Le prenotazioni vengono cancellate in automatico dopo 12 mesi (purgeOldBookings): i nomi restano qui.
import { phoneKey, readList, updateList } from "./common.js";
import { todayRome } from "./shop.js";
export const MESI_PRENOTAZIONI = 12;

// Data di oggi (Roma) meno N mesi, come YYYY-MM-DD
const monthsAgo = (n) => {
  const d = new Date(todayRome() + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};

// forget: id di prenotazioni future eliminate dal titolare, da non contare come visite.
// La rubrica si salva con updateList: se nello stesso istante viene aggiunto un contatto, non lo sovrascrive.
export async function syncRubrica(kv, forget = []) {
  const bookings = (await readList(kv, "bookings")).sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  const today = todayRome();
  let out = [];
  await updateList(kv, "contacts", (stored) => {
    const before = JSON.stringify(stored);
    const map = new Map(stored.map((c) => [phoneKey(c.phone), { ...c, seen: { ...c.seen }, addedAt: c.addedAt || (c.seen ? undefined : today) }]));
    for (const b of bookings) {
      const k = phoneKey(b.phone);
      let c = map.get(k);
      if (b.status === "cancelled") { if (c) delete c.seen[b.id]; continue; }
      if (!c) map.set(k, (c = { id: "ct_" + b.id, name: b.name, phone: b.phone, marketing: false, seen: {} }));
      c.seen[b.id] = b.date;
      const at = b.createdAt || "";
      // Il consenso resta finché non viene tolto: vale la spunta data dopo l'eventuale revoca (mOff).
      if (b.marketing === true && at > (c.mOff || "")) c.marketing = true;
    }
    out = [];
    for (const [, c] of map) {
      for (const id of forget) delete c.seen[id];
      const dates = Object.values(c.seen).sort();
      // Le visite sono solo quelle già avvenute; le prenotazioni future non contano.
      const past = dates.filter((x) => x <= today);
      c.visits = past.length;
      c.lastDate = past.length ? past[past.length - 1] : null;
      out.push(c);
    }
    return JSON.stringify(out) !== before ? out : null;
  });
  return out;
}

async function forgetInvites(kv, keys) {
  const inv = (await kv.get("invited", { type: "json" })) || {};
  let changed = false;
  for (const k of Object.keys(inv)) if (keys.includes(phoneKey(k))) { delete inv[k]; changed = true; }
  if (changed) await kv.put("invited", JSON.stringify(inv));
}

// Cancella le prenotazioni più vecchie di 12 mesi. Da chiamare DOPO syncRubrica,
// così i nomi sono già in rubrica. Non scrive nulla se non c'è niente da togliere.
export async function purgeOldBookings(kv) {
  const cutoff = monthsAgo(MESI_PRENOTAZIONI);
  const r = await updateList(kv, "bookings", (list) => {
    const keep = list.filter((b) => !b.date || b.date >= cutoff);
    return keep.length === list.length ? null : keep;
  });
  return r.changed;
}

// Cancellazione su richiesta del cliente: rubrica, prenotazioni e inviti.
export async function eraseClient(kv, phone) {
  const k = phoneKey(phone), keep = (x) => phoneKey(x.phone) !== k;
  const filt = (list) => { const n = list.filter(keep); return n.length === list.length ? null : n; };
  await updateList(kv, "bookings", filt);
  await updateList(kv, "contacts", filt);
  await forgetInvites(kv, [k]);
}
