// Einstiegspunkt: hostet Karte und Fotos selbst und startet danach index.tsx unveraendert.
// Besucher laden damit nichts von Drittservern (ausser den Kartenkacheln, die unser Server holt).

const UA = "greenman-firmenunterkuenfte/3.8 (info@green-man.de)";
const DIST = import.meta.dir + "/node_modules/leaflet/dist/";

// ---------- Karte ----------
const BBOX = { minLat: 51.9, maxLat: 52.9, minLon: 10.2, maxLon: 11.4 };
const MIN_Z = 8, MAX_Z = 17;
const lon2x = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
function tileAllowed(z: number, x: number, y: number): boolean {
  if (!(z >= MIN_Z && z <= MAX_Z)) return false;
  return x >= lon2x(BBOX.minLon, z) && x <= lon2x(BBOX.maxLon, z) && y >= lat2y(BBOX.maxLat, z) && y <= lat2y(BBOX.minLat, z);
}
const tiles = new Map<string, Uint8Array>();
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
    if (tiles.size > 3000) tiles.delete(tiles.keys().next().value as string);
    return new Response(buf, { headers });
  } catch {
    return new Response("Kachel nicht verfuegbar", { status: 502 });
  }
}

// ---------- Fotos ----------
// Original-Fotos liegen bei Elev8 (Google Cloud Storage). Wir liefern sie verkleinert ueber /img/<pfad>?w=<breite>.
// Aenderungen: Laedt Elev8 ein Foto unter neuer Adresse hoch, erscheint es sofort (neue Adresse = neuer Eintrag).
// Wird ein Foto unter gleicher Adresse ersetzt, prueft der Server nach spaetestens 6 Stunden per ETag nach.
const SRC = "https://storage.googleapis.com/elev8-public/";
const SRC_RE = /https:\/\/storage\.googleapis\.com\/elev8-public\/([A-Za-z0-9_\-\/.%]+)/g;
const REVALIDATE_MS = 6 * 3600_000;
let sharpMod: any = null;
try { sharpMod = (await import("sharp")).default; } catch (e) { console.error("sharp nicht verfuegbar, Fotos werden unverkleinert ausgeliefert:", (e as any)?.message); }

type Img = { buf: Uint8Array; type: string; at: number; etag: string | null; lm: string | null; raw: boolean };
const imgCache = new Map<string, Img>();
const imgInflight = new Map<string, Promise<Img | null>>();
const IMG_MAX = 500;
let imgActive = 0;
const imgWaiters: Array<() => void> = [];
async function slot() { if (imgActive >= 6) await new Promise<void>((r) => imgWaiters.push(r)); imgActive++; }
function release() { imgActive--; imgWaiters.shift()?.(); }

async function buildImg(path: string, w: number, webp: boolean, old: Img | null): Promise<Img | null> {
  await slot();
  try {
    const h: Record<string, string> = { "User-Agent": UA };
    if (old?.etag) h["If-None-Match"] = old.etag;
    if (old?.lm) h["If-Modified-Since"] = old.lm;
    const r = await fetch(SRC + path, { headers: h, signal: AbortSignal.timeout(15000) });
    if (r.status === 304 && old) return { ...old, at: Date.now() };
    if (!r.ok) return old; // bei Fehlern lieber die alte Version weiter zeigen
    const orig = new Uint8Array(await r.arrayBuffer());
    const etag = r.headers.get("etag"), lm = r.headers.get("last-modified");
    if (sharpMod) {
      try {
        let s = sharpMod(orig).rotate().resize({ width: w, withoutEnlargement: true });
        s = webp ? s.webp({ quality: 78 }) : s.jpeg({ quality: 80, mozjpeg: true });
        const out = await s.toBuffer();
        return { buf: new Uint8Array(out), type: webp ? "image/webp" : "image/jpeg", at: Date.now(), etag, lm, raw: false };
      } catch (e) { console.error("Bild nicht umwandelbar:", path, (e as any)?.message); }
    }
    return { buf: orig, type: r.headers.get("content-type") || "image/jpeg", at: Date.now(), etag, lm, raw: true };
  } catch (e) {
    console.error("Bild holen fehlgeschlagen:", path, (e as any)?.message);
    return old;
  } finally { release(); }
}

async function image(path: string, w: number, webp: boolean): Promise<Response> {
  const key = path + "|" + w + "|" + (webp ? "w" : "j");
  let c = imgCache.get(key) || null;
  if (!c || Date.now() - c.at > REVALIDATE_MS) {
    let p = imgInflight.get(key);
    if (!p) { p = buildImg(path, w, webp, c).finally(() => imgInflight.delete(key)); imgInflight.set(key, p); }
    if (!c) c = await p; // erster Abruf wartet, spaetere liefern sofort die alte Version und aktualisieren im Hintergrund
    else p.then((n) => { if (n) imgCache.set(key, n); });
  }
  if (!c) return new Response("Foto nicht verfuegbar", { status: 502 });
  imgCache.delete(key); imgCache.set(key, c);
  if (imgCache.size > IMG_MAX) imgCache.delete(imgCache.keys().next().value as string);
  return new Response(c.buf, { headers: { "Content-Type": c.type, "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400", Vary: "Accept", "X-Content-Type-Options": "nosniff" } });
}

// Zugriff nur auf Fotos und das Logo dieses Mandanten-Ordners, kein offener Proxy
function safeImgPath(p: string): string | null {
  let d = "";
  try { d = decodeURIComponent(p); } catch { return null; }
  if (!/^tenant\/[A-Za-z0-9_\-]+\/(?:listing|website-builder\/logo)\/[A-Za-z0-9_\-\/. ]+\.(?:jpe?g|png|webp)$/i.test(d) || d.includes("..")) return null;
  return d.split("/").map(encodeURIComponent).join("/");
}

function rewriteImages(text: string): string {
  // Kartenbilder klein, alles andere gross
  return text
    .replace(/(<span class="uimg"><img src=")https:\/\/storage\.googleapis\.com\/elev8-public\/([A-Za-z0-9_\-\/.%]+)/g, "$1/img/$2?w=520")
    .replace(/(content=")https:\/\/storage\.googleapis\.com\/elev8-public\/([A-Za-z0-9_\-\/.%]+)/g, "$1https://www.green-man.de/img/$2?w=1200")
    .replace(SRC_RE, "/img/$1?w=1200");
}

// ---------- Schrift (Inter wie auf green-man.de, von uns ausgeliefert) ----------
const FONT_HASH = "6327a85b529dde2bc8cfb54b44fdbbf945f1cee0";
let fontBuf: Uint8Array | null = null;
async function font(): Promise<Response> {
  if (!fontBuf) {
    try {
      const r = await fetch(SRC + "website-builder/_fonts/" + FONT_HASH + ".woff2", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) return new Response("Schrift nicht verfuegbar", { status: 502 });
      fontBuf = new Uint8Array(await r.arrayBuffer());
    } catch { return new Response("Schrift nicht verfuegbar", { status: 502 }); }
  }
  return new Response(fontBuf, { headers: { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
}

// ---------- Layout wie green-man.de ----------
// Hauptseite: Inter, runde Buttons in 9ABB50, Inhaltsbreite 1320 px, Radius 20 px, Footer in Papierton.
// Die eigene Kopfnavigation entfaellt, weil die Seite als Unterseite in die Navigation der Hauptseite eingebunden wird.
const LOGO = "tenant/0288a787-3ea8-4098-bbb6-6734735ac281/website-builder/logo/ca534903-5b28-4c29-9976-f77a5151f86a.png";
const SITE = `<style>
@font-face{font-family:Inter;font-style:normal;font-weight:300 700;font-display:swap;src:url(/fonts/inter.woff2) format('woff2')}
body,input,select,textarea,button{font-family:Inter,sans-serif}
body{background:#fbfaf6}
header{display:none!important}
h1,h2,h3,h4{font-weight:500!important;line-height:1.1}
h1{font-size:clamp(2.25rem,5vw,4.48rem)!important;letter-spacing:-.02em}
h2{font-size:clamp(1.75rem,3vw,2.56rem)!important;letter-spacing:-.02em}
.wrap{max-width:1320px!important;padding-left:clamp(1.25rem,5vw,4rem)!important;padding-right:clamp(1.25rem,5vw,4rem)!important}
section{padding-top:6rem;padding-bottom:6rem}
.hero{padding-top:9rem!important}
.btn,button.btn,a.btn{display:inline-flex!important;align-items:center;justify-content:center;gap:.5ch;white-space:nowrap;min-height:44px;padding:0 1.3rem!important;border-radius:999px!important;font-size:.875rem!important;font-weight:500!important;line-height:1;background:#9ABB50!important;color:#fff!important;border:1px solid transparent!important}
.btn:hover{filter:brightness(.92);transform:none!important;box-shadow:none!important}
.btn.ghost{background:transparent!important;color:#2b2623!important;border-color:rgba(43,38,35,.12)!important}
.btn.ghost:hover{border-color:#9ABB50!important;color:#9ABB50!important}
.panel{border-radius:20px}
footer{background:#f6f5ee!important;color:#5a554e!important;border-top:1px solid rgba(43,38,35,.12);padding:3rem 0 1.5rem!important}
footer a{color:#2b2623!important}
footer img{height:40px;width:auto}
</style>`;

const AUTO = `<style>.mapgate .btn{display:none!important}</style><script>(function(){var b=document.getElementById('map-load'),m=document.getElementById('map');if(!b||!m)return;function go(){if(b&&!b.disabled)b.click()}if('IntersectionObserver' in window){var o=new IntersectionObserver(function(e){if(e[0].isIntersecting){o.disconnect();go()}},{rootMargin:'300px'});o.observe(m)}else{go()}})();</script>`;

function patchHtml(html: string): string {
  return rewriteImages(html
    .replace(/#9bbb4f(?![0-9a-fA-F])/gi, "#9ABB50")
    .replace("https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", "/assets/leaflet.css")
    .replace("https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", "/assets/leaflet.js")
    .replace("https://tile.openstreetmap.org/{z}/{x}/{y}.png", "/tiles/{z}/{x}/{y}.png")
    .replace("padding:36px;max-width:760px}", "padding:36px}")
    .replace("Die Karte lädt Kartendaten von OpenStreetMap. Dabei wird Ihre IP-Adresse an diesen Dienst übertragen.", "Karte wird geladen …")
    .replace('<div style="font-weight:700;font-size:20px;color:#fff">green:man</div>', '<img src="/img/' + LOGO + '?w=400" alt="Green Man" width="120" height="40">')
    .replace("</head>", SITE + "</head>")
    .replace("</body>", AUTO + "</body>"));
}

// ---------- Auslieferung ----------
const ASSETS: Record<string, [string, string]> = {
  "/assets/leaflet.js": ["leaflet.js", "application/javascript; charset=utf-8"],
  "/assets/leaflet.css": ["leaflet.css", "text/css; charset=utf-8"],
};

const origServe = Bun.serve.bind(Bun) as any;
(Bun as any).serve = (opts: any) => {
  const inner = opts.fetch;
  return origServe({
    ...opts,
    async fetch(req: Request, server: any) {
      if (req.method === "GET") {
        const u = new URL(req.url);
        const p = u.pathname;
        const a = ASSETS[p];
        if (a) return new Response(Bun.file(DIST + a[0]), { headers: { "Content-Type": a[1], "Cache-Control": "public, max-age=86400" } });
        if (p === "/fonts/inter.woff2") return font();
        const m = p.match(/^\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/);
        if (m) {
          const z = Number(m[1]), x = Number(m[2]), y = Number(m[3]);
          return tileAllowed(z, x, y) ? tile(z, x, y) : new Response("Ausserhalb des Kartenbereichs", { status: 404 });
        }
        if (p.startsWith("/img/")) {
          const sp = safeImgPath(p.slice(5));
          if (!sp) return new Response("nicht gefunden", { status: 404 });
          const w = Math.max(200, Math.min(1600, Number(u.searchParams.get("w")) || 1200));
          const webp = (req.headers.get("accept") || "").includes("image/webp");
          return image(sp, Math.round(w / 100) * 100, webp);
        }
      }
      const res: Response = await inner.call(opts, req, server);
      const ct = res.headers.get("content-type") || "";
      if (req.method === "GET" && res.status === 200 && (ct.startsWith("text/html") || (ct.startsWith("application/json") && new URL(req.url).pathname.startsWith("/api/unit")))) {
        const headers = new Headers(res.headers);
        headers.delete("content-length");
        const t = await res.text();
        return new Response(ct.startsWith("text/html") ? patchHtml(t) : rewriteImages(t), { status: 200, headers });
      }
      return res;
    },
  });
};

await import("./index.tsx");
