// Indirizzo riservato /titolare: serve la stessa app dei clienti SENZA reindirizzare,
// così l'indirizzo resta /titolare e l'app (index.html) riconosce l'area riservata dal percorso.
// La protezione vera resta sul server: PIN e ruoli su ogni funzione /api/...
export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Metodo non consentito", { status: 405 });
  }
  const url = new URL(request.url);
  url.pathname = "/";
  const res = await env.ASSETS.fetch(new Request(url.toString(), { method: request.method, headers: request.headers }));
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex, nofollow");
  out.headers.set("Cache-Control", "no-store");
  return out;
}
