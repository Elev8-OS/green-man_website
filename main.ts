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

// Zugriff nur auf Fotos dieses Mandanten-Ordners, kein offener Proxy
function safeImgPath(p: string): string | null {
  let d = "";
  try { d = decodeURIComponent(p); } catch { return null; }
  if (!/^tenant\/[A-Za-z0-9_\-]+\/listing\/[A-Za-z0-9_\-\/. ]+\.(?:jpe?g|png|webp)$/i.test(d) || d.includes("..")) return null;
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

// ---------- Apartment-Kacheln wie auf green-man.de ----------
// Aufbau der Hauptseite: Foto 4:3, darunter Name links und Ort (gruen, kursiv) rechts,
// Datenzeile mit Personen- und Bettensymbol, unten rechts "Details →".
// Preis und Quadratmeter zeigt unsere Kachel nicht, weil die Kachel dazu keine Daten hat.
const ICON_P = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>';
const ICON_B = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 9V5a1 1 0 0 1 1-1h18a1 1 0 0 1 1 1v4"></path><path d="M2 11h20v7"></path><path d="M2 18v2M22 18v2"></path><path d="M6 11V9a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"></path></svg>';
const CARD_RE = /<span class="uimg">(<img[^>]*>)<span class="badge">bis (\d+) Personen<\/span><\/span><span class="ub"><span class="un">([^<]*)<\/span><span class="chips">((?:<i>[^<]*<\/i>)*)<\/span><span class="umore">[^<]*<\/span><\/span>/g;
function cards(html: string): string {
  return html.replace(CARD_RE, (_m, img: string, cap: string, name: string, chips: string) => {
    const parts = Array.from(chips.matchAll(/<i>([^<]*)<\/i>/g)).map((x) => x[1]);
    const spec = [ICON_P + cap].concat(parts.map((p) => (/Bett/.test(p) ? ICON_B + p : p))).join(" · ");
    return '<span class="uimg">' + img + '</span><span class="ub"><span class="utop"><span class="un">' + name + '</span><span class="uloc">Wolfsburg</span></span><span class="uspec">' + spec + '</span><span class="ufoot"><span class="umore">Details →</span></span></span>';
  });
}

// ---------- Layout wie green-man.de ----------
// Hauptseite: Inter, runde Buttons in 9ABB50, Inhaltsbreite 1320 px, Radius 20 px.
// Kopfnavigation und Footer entfallen, weil die Seite als Unterseite in Navigation und Footer der Hauptseite eingebunden wird.
// Hero: Foto in voller Deckkraft, nur ein neutraler dunkler Verlauf fuer die Lesbarkeit (kein gruener Filter).
const SITE = `<style>
@font-face{font-family:Inter;font-style:normal;font-weight:300 700;font-display:swap;src:url(/fonts/inter.woff2) format('woff2')}
body,input,select,textarea,button{font-family:Inter,sans-serif}
body{background:#fbfaf6}
header,footer{display:none!important}
h1,h2,h3,h4{font-weight:500!important;line-height:1.1}
h1{font-size:clamp(2.25rem,5vw,4.48rem)!important;letter-spacing:-.02em}
h2{font-size:clamp(1.75rem,3vw,2.56rem)!important;letter-spacing:-.02em}
.wrap{max-width:1320px!important;padding-left:clamp(1.25rem,5vw,4rem)!important;padding-right:clamp(1.25rem,5vw,4rem)!important}
section{padding-top:6rem;padding-bottom:6rem}
.hero{padding-top:9rem!important;background:#2b2623!important;isolation:isolate}
.hero .bg{opacity:1!important;z-index:-2}
.hero::after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(180deg,rgba(15,12,10,.45) 0%,rgba(15,12,10,.35) 40%,rgba(15,12,10,.72) 100%)}
.hero p{color:#fff!important}
.hero .eyebrow{color:rgba(255,255,255,.85)!important}
.btn,button.btn,a.btn{display:inline-flex!important;align-items:center;justify-content:center;gap:.5ch;white-space:nowrap;min-height:44px;padding:0 1.3rem!important;border-radius:999px!important;font-size:.875rem!important;font-weight:500!important;line-height:1;background:#9ABB50!important;color:#fff!important;border:1px solid transparent!important}
.btn:hover{filter:brightness(.92);transform:none!important;box-shadow:none!important}
.btn.ghost{background:transparent!important;color:#2b2623!important;border-color:rgba(43,38,35,.12)!important}
.btn.ghost:hover{border-color:#9ABB50!important;color:#9ABB50!important}
.panel{border-radius:20px}
.uc{background:transparent!important;border:0!important;box-shadow:none!important;padding:0!important}
.uc .ucb{display:flex!important;flex-direction:column;width:100%;height:100%;padding:0!important;margin:0;text-align:left;font:inherit;color:#2b2623;background:#fbfaf6!important;border:1px solid rgba(43,38,35,.12)!important;border-radius:20px!important;overflow:hidden;box-shadow:none!important;cursor:pointer;transform:none!important}
.uc .ucb:hover{border-color:rgba(43,38,35,.25)!important}
.uc .uimg{border-radius:0!important}
.uc .badge,.uc .chips{display:none!important}
.uc .ub{display:flex!important;flex-direction:column;gap:4px;padding:16px 20px 20px!important;flex:1}
.uc .utop{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.uc .un{font-size:1.4rem!important;font-weight:500!important;line-height:1.1;color:#2b2623!important}
.uc .uloc{color:#9ABB50;font-style:italic}
.uc .uspec{display:block;font-size:.85rem;line-height:1.65;color:#5a554e;margin:.85rem 0}
.uc .uspec svg{vertical-align:-2px;margin-right:5px}
.uc .ufoot{display:flex;justify-content:flex-end;padding-top:8px;margin-top:auto}
.uc .umore{margin:0!important;color:#9ABB50!important;font-weight:500!important;font-size:.85rem!important}
</style>`;

const AUTO = `<style>.mapgate .btn{display:none!important}</style><script>(function(){var b=document.getElementById('map-load'),m=document.getElementById('map');if(!b||!m)return;function go(){if(b&&!b.disabled)b.click()}if('IntersectionObserver' in window){var o=new IntersectionObserver(function(e){if(e[0].isIntersecting){o.disconnect();go()}},{rootMargin:'300px'});o.observe(m)}else{go()}})();</script>`;

function patchHtml(html: string): string {
  return rewriteImages(cards(html)
    .replace(/#9bbb4f(?![0-9a-fA-F])/gi, "#9ABB50")
    .replace("https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", "/assets/leaflet.css")
    .replace("https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", "/assets/leaflet.js")
    .replace("https://tile.openstreetmap.org/{z}/{x}/{y}.png", "/tiles/{z}/{x}/{y}.png")
    .replace("padding:36px;max-width:760px}", "padding:36px}")
    .replace("Die Karte lädt Kartendaten von OpenStreetMap. Dabei wird Ihre IP-Adresse an diesen Dienst übertragen.", "Karte wird geladen …")
    .replace(/<footer[\s\S]*?<\/footer>/, "")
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
