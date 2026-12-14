// POST /api/bookingops  (solo titolare/sviluppatore)
// Operazioni sulle prenotazioni applicate all'elenco AGGIORNATO del server, così
// non si sovrascrivono prenotazioni arrivate nel frattempo.
//   { op: "seen", ids: [...] }     segna come viste le prenotazioni indicate
//   { op: "delete", id }           elimina una prenotazione
//   { op: "purge", before: "YYYY-MM-DD" }  elimina quelle con data precedente
//   { op: "clear" }                elimina tutte
import { json, getRole, isOwner, readJson, readList, serverError, sleep } from "../_lib/common.js";
import { syncRubrica } from "../_lib/rubrica.js";
import { todayRome } from "../_lib/shop.js";

const KEY = "bookings";

export async function onRequestPost({ request, env }) {
  try {
    const role = await getRole(request, env);
    if (!role) return json({ error: "Non autorizzato" }, 401);
    if (!isOwner(role)) return json({ error: "Accesso riservato al titolare" }, 403);
    const kv = env.HAIREVOLUTION_KV;
    if (!kv) return json({ error: "Configurazione del server incompleta" }, 500);
    const body = (await readJson(request)) || {};
    const read = () => readList(kv, KEY);

    const apply = (list) => {
      if (body.op === "seen") {
        const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
        return list.map((b) => (ids.has(b.id) ? { ...b, seenByOwner: true } : b));
      }
      if (body.op === "delete") return typeof body.id === "string" ? list.filter((b) => b.id !== body.id) : null;
      if (body.op === "purge") return /^\d{4}-\d{2}-\d{2}$/.test(body.before || "") ? list.filter((b) => b.date >= body.before) : null;
      if (body.op === "clear") return [];
      return null;
    };
    if (apply([]) === null) return json({ error: "Operazione non valida" }, 400);

    // Prima di cancellare, salva i nomi in rubrica
    if (["delete", "purge", "clear"].includes(body.op)) {
      const all = await read(), next = apply(all);
      if (next) {
        // Eliminazione singola: la visita non conta più. Pulizia o azzeramento: si tolgono solo le future.
        // Il nome resta in rubrica: il sync lo salva prima che la prenotazione venga tolta.
        const kept = new Set(next.map((b) => b.id));
        await syncRubrica(kv, all.filter((b) => !kept.has(b.id) && (body.op === "delete" || b.date > todayRome())).map((b) => b.id));
      }
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const updated = apply(await read());
      await kv.put(KEY, JSON.stringify(updated));
      await sleep(40);
      const check = await read();
      // Ripete se, nel frattempo, un'altra scrittura ha annullato questa modifica
      if (JSON.stringify(check) === JSON.stringify(updated)) return json({ bookings: check });
      await sleep(30 + Math.random() * 120);
    }
    return json({ error: "Server occupato, riprova tra un istante." }, 503);
  } catch (err) { return serverError(err); }
}
