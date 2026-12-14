// Funzione Cloudflare Pages per HairEvolution BarberApp.
// Gestisce le pause giornaliere (mattina/pomeriggio) impostate a
// discrezione del titolare, usando Cloudflare KV come database.
//
// Endpoint: /api/breaks
//   GET -> restituisce le pause attuali
//   PUT -> aggiorna le voci inviate (le altre restano com'erano)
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

// Controlla e pulisce le impostazioni ricevute. Si possono inviare anche solo alcune voci
// (pause, ferie, soglia fedeltà, tutto esaurito): le altre restano come sono sul server.
function cleanBreaks(b){
  if(!b || typeof b !== "object" || Array.isArray(b)) return null;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/, day = /^\d{4}-\d{2}-\d{2}$/;
  const out = {};
  for(const k of ["morning", "afternoon"]){
    if(b[k] === undefined) continue;
    const x = b[k] && typeof b[k] === "object" ? b[k] : {};
    const p = {
      enabled: x.enabled === true,
      start: time.test(x.start) ? x.start : DEFAULT_BREAKS[k].start,
      end: time.test(x.end) ? x.end : DEFAULT_BREAKS[k].end,
    };
    if(p.enabled && p.end <= p.start) return { error: "La pausa deve finire dopo l'inizio" };
    out[k] = p;
  }
  if(b.vacation !== undefined){
    const v = b.vacation && typeof b.vacation === "object" ? b.vacation : {};
    out.vacation = { enabled: v.enabled === true, start: day.test(v.start) ? v.start : "", end: day.test(v.end) ? v.end : "" };
    if(out.vacation.start && out.vacation.end && out.vacation.end < out.vacation.start) out.vacation.end = out.vacation.start;
  }
  if(b.loyaltyVisits !== undefined){
    const lv = Number(b.loyaltyVisits);
    out.loyaltyVisits = Number.isInteger(lv) && lv >= 2 && lv <= 50 ? lv : 10;
  }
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
      const part = cleanBreaks(body && body.breaks);
      if(!part || part.error){
        return new Response(JSON.stringify({ error: (part && part.error) || "Dati pause non validi" }), { status: 400, headers });
      }
      // Unisce con quanto già salvato: un dispositivo con dati vecchi non cancella le voci che non ha toccato.
      const cur = await kv.get(KV_KEY, { type: "json" });
      const breaks = { ...DEFAULT_BREAKS, ...(cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {}), ...part };
      await kv.put(KV_KEY, JSON.stringify(breaks));
      return new Response(JSON.stringify({ breaks }), { status: 200, headers });
    }

    return new Response(JSON.stringify({ error: "Metodo non supportato" }), { status: 405, headers });

  } catch(err){
    console.error(err);
    return new Response(JSON.stringify({ error: "Errore interno, riprova tra poco." }), { status: 500, headers });
  }
}
