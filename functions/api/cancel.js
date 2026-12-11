// POST /api/cancel { id, phone } -> annulla una prenotazione se il telefono combacia
// e mancano almeno 60 minuti all'appuntamento (ora di Roma).
import { json, getRole, phoneKey, minutesUntil, readJson, updateList, limited, bump, serverError, maskName } from "../_lib/common.js";

const MIN_MINUTES = 60;

export async function onRequestPost({ request, env }) {
  try {
    const role = await getRole(request, env);
    if (!role) return json({ error: "Non autorizzato" }, 401);
    const kv = env.HAIREVOLUTION_KV;
    if (!kv) return json({ error: "Configurazione del server incompleta" }, 500);
    // Come per la ricerca: il limite conta solo i tentativi falliti (id o telefono sbagliati).
    if (await limited(kv, request, "cancel", 10)) return json({ error: "Troppi tentativi. Riprova tra 15 minuti." }, 429);
    const { id, phone } = (await readJson(request)) || {};
    if (typeof id !== "string" || typeof phone !== "string") return json({ error: "Dati non validi" }, 400);

    let result = null;
    const r = await updateList(kv, "bookings", (all) => {
      result = null;
      const target = all.find((b) => b.id === id && b.status !== "cancelled");
      if (!target || phoneKey(target.phone) !== phoneKey(phone)) { result = { notFound: true }; return null; }
      if (minutesUntil(target.date, target.time) < MIN_MINUTES) { result = { late: true }; return null; }
      result = { target };
      // La prenotazione non viene cancellata: resta visibile al titolare come disdetta e libera lo slot.
      return all.map((b) => b.id === id ? { ...b, status: "cancelled", cancelledAt: new Date().toISOString(), seenByOwner: false } : b);
    });
    if (result && result.notFound) { await bump(kv, request, "cancel", 900); return json({ error: "Prenotazione non trovata" }, 404); }
    if (result && result.late) return json({ error: "Troppo tardi per disdire" }, 409);
    if (r.failed || !result || !result.target) return json({ error: "Server occupato, riprova tra un istante." }, 503);
    const t = result.target;
    return json({ booking: { date: t.date, time: t.time, serviceId: t.serviceId, name: maskName(t.name) } });
  } catch (err) { return serverError(err); }
}
