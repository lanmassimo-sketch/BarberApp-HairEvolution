// POST /api/mybookings { phone } -> prenotazioni di quel numero (senza dati di altri clienti)
// Il nome è abbreviato ("Luca B."): chi prova un numero altrui non vede il nome completo.
import { json, getRole, phoneKey, limited, bump, readJson, readList, maskName, serverError } from "../_lib/common.js";

export async function onRequestPost({ request, env }) {
  try {
    const role = await getRole(request, env);
    if (!role) return json({ error: "Non autorizzato" }, 401);
    const kv = env.HAIREVOLUTION_KV;
    if (!kv) return json({ error: "Configurazione del server incompleta" }, 500);
    // Il limite conta solo le ricerche senza risultato (chi prova numeri a caso), non quelle riuscite.
    if (await limited(kv, request, "mine", 15)) return json({ error: "Troppe ricerche senza risultato. Riprova tra 15 minuti." }, 429);
    const body = (await readJson(request)) || {};
    const key = phoneKey(body.phone);
    if (key.length < 6) return json({ bookings: [] });
    const all = await readList(kv, "bookings");
    const mine = all.filter((b) => b.status !== "cancelled" && phoneKey(b.phone) === key).map((b) => ({ id: b.id, date: b.date, time: b.time, serviceId: b.serviceId, name: maskName(b.name) }));
    if (!mine.length) await bump(kv, request, "mine", 900);
    return json({ bookings: mine });
  } catch (err) { return serverError(err); }
}
