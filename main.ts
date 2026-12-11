// Einstiegspunkt: hostet die Karte selbst (Leaflet lokal, Kacheln ueber eigenen Cache-Proxy)
// und startet danach index.tsx unveraendert. Besucher laden damit nichts von Drittservern.

const UA = "greenman-firmenunterkuenfte/3.6 (info@green-man.de)";
const DIST = import.meta.dir + "/node_modules/leaflet/dist/";

// Nur die Region Wolfsburg wird ausgeliefert (Schutz vor Missbrauch des Kachelservers)
const BBOX = { minLat: 51.9, maxLat: 52.9, minLon: 10.2, maxLon: 11.4 };
const MIN_Z = 8, MAX_Z = 17;
const lon2x = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
function tileAllowed(z: number, x: number, y: number): boolean {
  if (!(z >= MIN_Z && z <= MAX_Z)) return false;
  const x0 = lon2x(BBOX.minLon, z), x1 = lon2x(BBOX.maxLon, z);
  const y0 = lat2y(BBOX.maxLat, z), y1 = lat2y(BBOX.minLat, z);
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

const tiles = new Map<string, Uint8Array>();
const TILE_MAX = 3000;
let upstreamWindow: number[] = [];

async function tile(z: number, x: number, y: number): Promise<Response> {
  const key = z + "/" + x + "/" + y;
  const headers = { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800", "X-Content-Type-Options": "nosniff" };
  const hit = tiles.get(key);
  if (hit) { tiles.delete(key); tiles.set(key, hit); return new Response(hit, { headers }); }
  const now = Date.now();
  upstreamWindow = upstreamWindow.filter((t) => now - t < 60_000);
  if (upstreamWindow.length >= 150) return new Response("Zu viele Kartenanfragen", { status: 429, headers: { "Retry-After": "30" } });
  upstreamWindow.push(now);
  try {
    const r = await fetch("https://tile.openstreetmap.org/" + key + ".png", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return new Response("Kachel nicht verfuegbar", { status: 502 });
    const buf = new Uint8Array(await r.arrayBuffer());
    tiles.set(key, buf);
    if (tiles.size > TILE_MAX) tiles.delete(tiles.keys().next().value as string);
    return new Response(buf, { headers });
  } catch {
    return new Response("Kachel nicht verfuegbar", { status: 502 });
  }
}

const ASSETS: Record<string, [string, string]> = {
  "/assets/leaflet.js": ["leaflet.js", "application/javascript; charset=utf-8"],
  "/assets/leaflet.css": ["leaflet.css", "text/css; charset=utf-8"],
};

// Die Karte laedt automatisch, sobald sie in Sicht kommt (kein Klick, kein Hinweis noetig)
const AUTO = `<style>.mapgate .btn{display:none}</style><script>(function(){var b=document.getElementById('map-load'),m=document.getElementById('map');if(!b||!m)return;function go(){if(b&&!b.disabled)b.click()}if('IntersectionObserver' in window){var o=new IntersectionObserver(function(e){if(e[0].isIntersecting){o.disconnect();go()}},{rootMargin:'300px'});o.observe(m)}else{go()}})();</script>`;

function patchHtml(html: string): string {
  return html
    .replace("https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", "/assets/leaflet.css")
    .replace("https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", "/assets/leaflet.js")
    .replace("https://tile.openstreetmap.org/{z}/{x}/{y}.png", "/tiles/{z}/{x}/{y}.png")
    .replace("Die Karte lädt Kartendaten von OpenStreetMap. Dabei wird Ihre IP-Adresse an diesen Dienst übertragen.", "Karte wird geladen …")
    .replace("</body>", AUTO + "</body>");
}

const origServe = Bun.serve.bind(Bun) as any;
(Bun as any).serve = (opts: any) => {
  const inner = opts.fetch;
  return origServe({
    ...opts,
    async fetch(req: Request, server: any) {
      if (req.method === "GET") {
        const p = new URL(req.url).pathname;
        const a = ASSETS[p];
        if (a) return new Response(Bun.file(DIST + a[0]), { headers: { "Content-Type": a[1], "Cache-Control": "public, max-age=86400" } });
        const m = p.match(/^\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/);
        if (m) {
          const z = Number(m[1]), x = Number(m[2]), y = Number(m[3]);
          return tileAllowed(z, x, y) ? tile(z, x, y) : new Response("Ausserhalb des Kartenbereichs", { status: 404 });
        }
      }
      const res: Response = await inner.call(opts, req, server);
      if (req.method === "GET" && res.status === 200 && (res.headers.get("content-type") || "").startsWith("text/html")) {
        const headers = new Headers(res.headers);
        headers.delete("content-length");
        return new Response(patchHtml(await res.text()), { status: 200, headers });
      }
      return res;
    },
  });
};

await import("./index.tsx");
