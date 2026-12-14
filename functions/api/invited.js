// Funzione Cloudflare Pages per HairEvolution BarberApp.
// Traccia quando un cliente della rubrica e' stato invitato l'ultima volta
// (data dell'ultimo click su "Invita"), usando Cloudflare KV.
//
// Endpoint: /api/invited
//   GET -> restituisce il registro degli inviti
//   PUT -> aggiunge/aggiorna le voci inviate (le altre restano com'erano)
//
// Richiede lo stesso binding KV usato da bookings.js: HAIREVOLUTION_KV
// (Settings > Functions > KV namespace bindings).

import { getRole, isOwner, readJson } from "../_lib/common.js";

const KV_KEY = "invited";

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
  if(!isOwner(role)){
    return new Response(JSON.stringify({ error: "Accesso riservato al titolare" }), { status: 403, headers });
  }

  const kv = env.HAIREVOLUTION_KV;
  if(!kv){
    return new Response(JSON.stringify({ error: "KV namespace non collegato. Controlla il binding HAIREVOLUTION_KV nelle impostazioni del progetto." }), { status: 500, headers });
  }

  try {
    if(request.method === "GET"){
      const data = await kv.get(KV_KEY, { type: "json" });
      return new Response(JSON.stringify({ invited: data || {} }), { status: 200, headers });
    }

    if(request.method === "PUT"){
      const body = await readJson(request);
      const src = body && body.invited;
      if(!src || typeof src !== "object" || Array.isArray(src)){
        return new Response(JSON.stringify({ error: "Dati inviti non validi" }), { status: 400, headers });
      }
      // Solo telefono -> data/testo breve; massimo 3000 voci.
      const invited = {};
      for(const [k, v] of Object.entries(src).slice(0, 3000)){
        if(k.length <= 40 && (typeof v === "string" || typeof v === "number")) invited[k] = typeof v === "string" ? v.slice(0, 40) : v;
      }
      // Unisce con quanto già salvato: un dispositivo con dati vecchi non cancella gli inviti di un altro.
      const cur = await kv.get(KV_KEY, { type: "json" });
      const merged = { ...(cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {}), ...invited };
      const keys = Object.keys(merged);
      for(const k of keys.slice(0, Math.max(0, keys.length - 3000))) delete merged[k];
      await kv.put(KV_KEY, JSON.stringify(merged));
      return new Response(JSON.stringify({ invited: merged }), { status: 200, headers });
    }

    return new Response(JSON.stringify({ error: "Metodo non supportato" }), { status: 405, headers });

  } catch(err){
    console.error(err);
    return new Response(JSON.stringify({ error: "Errore interno, riprova tra poco." }), { status: 500, headers });
  }
}
