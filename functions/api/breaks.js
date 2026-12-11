// Funzione Cloudflare Pages per HairEvolution BarberApp.
// Gestisce le pause giornaliere (mattina/pomeriggio) impostate a
// discrezione del titolare, usando Cloudflare KV come database.
//
// Endpoint: /api/breaks
//   GET -> restituisce le pause attuali
//   PUT -> sovrascrive le pause
//
// Richiede lo stesso binding KV usato da bookings.js: HAIREVOLUTION_KV
// (Settings > Functions > KV namespace bindings).

import { getRole, isOwner, readJson } from "../_lib/common.js";

const KV_KEY = "breaks";

const DEFAULT_BREAKS = {
  morning: { enabled: false, start: "12:00", end: "12:15" },
  afternoon: { enabled: false, start: "17:00", end: "17:15" },
  vacation: { enabled: false, start: "", end: "" },
  loyaltyVisits: 10,
};

// Controlla e pulisce le pause ricevute: orari HH:MM, date YYYY-MM-DD, elenco "tutto esaurito" limitato.
function cleanBreaks(b){
  if(!b || typeof b !== "object" || Array.isArray(b)) return null;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/, day = /^\d{4}-\d{2}-\d{2}$/;
  const part = (x, def) => ({
    enabled: !!x && x.enabled === true,
    start: x && time.test(x.start) ? x.start : def.start,
    end: x && time.test(x.end) ? x.end : def.end,
  });
  const v = b.vacation || {};
  const out = {
    morning: part(b.morning, DEFAULT_BREAKS.morning),
    afternoon: part(b.afternoon, DEFAULT_BREAKS.afternoon),
    vacation: { enabled: v.enabled === true, start: day.test(v.start) ? v.start : "", end: day.test(v.end) ? v.end : "" },
  };
  const lv = Number(b.loyaltyVisits);
  out.loyaltyVisits = Number.isInteger(lv) && lv >= 2 && lv <= 50 ? lv : 10;
  if(Array.isArray(b.soldOut)){
    out.soldOut = b.soldOut.filter((k) => typeof k === "string" && /^\d{4}-\d{2}-\d{2}(\|[mp])?$/.test(k)).slice(0, 400);
  }
  return out;
}

function corsHeaders(){
  return {
    "Access-Control-Allow-Origin": "https://barberapp-hairevolution.pages.dev",
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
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
      const data = await kv.get(KV_KEY, { type: "json" });
      return new Response(JSON.stringify({ breaks: data || DEFAULT_BREAKS }), { status: 200, headers });
    }

    if(request.method === "PUT"){
      if(!isOwner(role)){
        return new Response(JSON.stringify({ error: "Accesso riservato al titolare" }), { status: 403, headers });
      }
      const body = await readJson(request);
      const breaks = cleanBreaks(body && body.breaks);
      if(!breaks){
        return new Response(JSON.stringify({ error: "Dati pause non validi" }), { status: 400, headers });
      }
      await kv.put(KV_KEY, JSON.stringify(breaks));
      return new Response(JSON.stringify({ breaks }), { status: 200, headers });
    }

    return new Response(JSON.stringify({ error: "Metodo non supportato" }), { status: 405, headers });

  } catch(err){
    console.error(err);
    return new Response(JSON.stringify({ error: "Errore interno, riprova tra poco." }), { status: 500, headers });
  }
}
