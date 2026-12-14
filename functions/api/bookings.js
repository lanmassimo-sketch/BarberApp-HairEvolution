// Funzione Cloudflare Pages per HairEvolution BarberApp.
// Gestisce le prenotazioni usando Cloudflare KV come database semplice,
// così sono condivise tra tutti i dispositivi (non più solo nel browser
// di chi ha prenotato).
//
// Endpoint: /api/bookings
//   GET  -> restituisce tutte le prenotazioni
//   POST -> aggiunge una nuova prenotazione
//   PUT  -> non più usato: le modifiche del titolare passano da /api/bookingops
//
// Richiede un binding KV chiamato HAIREVOLUTION_KV nelle impostazioni
// del progetto Cloudflare Pages (Settings > Functions > KV namespace bindings).

import { getRole, isOwner, phoneKey, sleep, limited, bump } from "../_lib/common.js";
import { validateBooking, overlaps, todayRome, closedReason, MAX_FUTURE_PER_PHONE, MAX_NEW_PER_HOUR } from "../_lib/shop.js";

const KV_KEY = "bookings";

function corsHeaders(){
  return {
    "Access-Control-Allow-Origin": "https://barberapp-hairevolution.pages.dev",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

// Per i clienti: solo gli slot occupati da oggi in poi, senza nomi né telefoni.
const busyOnly = (list) => { const today = todayRome(); return list.filter((b) => b.status !== "cancelled" && b.date >= today).map((b) => ({ id: "x", date: b.date, time: b.time, serviceId: b.serviceId, seenByOwner: true })); };

async function readBookings(kv){
  const data = await kv.get(KV_KEY, { type: "json" });
  return Array.isArray(data) ? data : [];
}

async function writeBookings(kv, bookings){
  await kv.put(KV_KEY, JSON.stringify(bookings));
}

export async function onRequest(context){
  const { request, env } = context;
  const headers = { "Content-Type": "application/json", ...corsHeaders() };

  if(request.method === "OPTIONS"){
    return new Response(null, { status: 204, headers });
  }

  // Richiede un token di accesso valido (Authorization: Bearer ...), ottenuto da /api/auth.
  const role = await getRole(request, env);
  if(!role){
    return new Response(JSON.stringify({ error: "Non autorizzato" }), { status: 401, headers });
  }

  const kv = env.HAIREVOLUTION_KV;
  if(!kv){
    return new Response(JSON.stringify({ error: "KV namespace non collegato. Controlla il binding HAIREVOLUTION_KV nelle impostazioni del progetto." }), { status: 500, headers });
  }

  try {
    if(request.method === "GET"){
      const bookings = await readBookings(kv);
      return new Response(JSON.stringify({ bookings: isOwner(role) ? bookings : busyOnly(bookings) }), { status: 200, headers });
    }

    if(request.method === "POST"){
      if(await limited(kv, request, "book", MAX_NEW_PER_HOUR)){
        return new Response(JSON.stringify({ error: "Troppe prenotazioni in poco tempo. Riprova tra un'ora o chiama il negozio." }), { status: 429, headers });
      }
      const input = await request.json().catch(() => null);
      const v = validateBooking(input);
      if(v.error){
        return new Response(JSON.stringify({ error: v.error }), { status: 400, headers });
      }
      const settings = await kv.get("breaks", { type: "json" });
      const closed = closedReason(settings, v.value.date, v.start);
      if(closed){
        return new Response(JSON.stringify({ error: closed + ". Scegli un altro orario o un'altra data." }), { status: 409, headers });
      }
      const sold = (settings && settings.soldOut) || [];
      if(sold.includes(v.value.date) || sold.includes(v.value.date + "|" + (v.start < 13 * 60 ? "m" : "p"))){
        return new Response(JSON.stringify({ error: "Tutto esaurito in questa fascia. Scegli un altro orario o un'altra data." }), { status: 409, headers });
      }
      const booking = {
        id: "bk_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
        ...v.value,
        seenByOwner: false,
        createdAt: new Date().toISOString(),
      };
      // Rilegge, controlla la sovrapposizione, salva e verifica che la prenotazione sia rimasta
      // (se un'altra richiesta ha scritto nello stesso istante, riprova).
      for(let attempt = 0; attempt < 4; attempt++){
        const bookings = await readBookings(kv);
        // Già presente (scritta da un tentativo precedente o inviata due volte dallo stesso cliente): esito positivo.
        const already = bookings.find((x) => x.id === booking.id || (x.status !== "cancelled" && x.date === booking.date && x.time === booking.time && x.serviceId === booking.serviceId && phoneKey(x.phone) === phoneKey(booking.phone)));
        if(already){
          return new Response(JSON.stringify({ booking: already, bookings: isOwner(role) ? bookings : busyOnly(bookings) }), { status: 201, headers });
        }
        const today = todayRome();
        const mine = bookings.filter((x) => x.status !== "cancelled" && x.date >= today && phoneKey(x.phone) === phoneKey(booking.phone)).length;
        if(mine >= MAX_FUTURE_PER_PHONE){
          return new Response(JSON.stringify({ error: "Con questo numero hai già " + MAX_FUTURE_PER_PHONE + " prenotazioni future. Disdicine una o chiama il negozio." }), { status: 429, headers });
        }
        if(overlaps(bookings, booking.date, v.start, v.dur, booking.id)){
          return new Response(JSON.stringify({ error: "Questo orario è appena stato prenotato da un altro cliente. Scegline un altro." }), { status: 409, headers });
        }
        bookings.push(booking);
        await writeBookings(kv, bookings);
        // Doppia verifica a distanza di un attimo: riduce il rischio che una scrittura
        // simultanea di un'altra richiesta cancelli questa prenotazione dopo la conferma.
        await sleep(40);
        let check = await readBookings(kv);
        if(check.some((x) => x.id === booking.id)){
          await sleep(60);
          check = await readBookings(kv);
          if(check.some((x) => x.id === booking.id)){
            try { await bump(kv, request, "book", 3600); } catch(e) { console.error(e); }
            return new Response(JSON.stringify({ booking, bookings: isOwner(role) ? check : busyOnly(check) }), { status: 201, headers });
          }
        }
        await sleep(30 + Math.random() * 120);
      }
      return new Response(JSON.stringify({ error: "Server occupato, riprova tra un istante." }), { status: 503, headers });
    }

    if(request.method === "PUT"){
      return new Response(JSON.stringify({ error: "Metodo non più supportato: usa /api/bookingops" }), { status: 405, headers });
    }

    return new Response(JSON.stringify({ error: "Metodo non supportato" }), { status: 405, headers });

  } catch(err){
    console.error(err);
    return new Response(JSON.stringify({ error: "Errore interno, riprova tra poco." }), { status: 500, headers });
  }
}
