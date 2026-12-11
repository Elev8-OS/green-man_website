import "zod@3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

// Green Man Firmenunterkünfte: Seite + API (v3.5)
// Variablen: ELEV8_MCP_TOKEN (Pflicht), ELEV8_MCP_URL, ALLOWED_ORIGIN, FIRMEN_TAG
// Anfragen: INQUIRY_EMAIL_TO (+ RESEND_API_KEY, INQUIRY_EMAIL_FROM) und/oder INQUIRY_WEBHOOK_URL
// Tracking (optional): GADS_ID (AW-123456789), GADS_LABEL, GTM_ID

const PORT = Number(Bun.env.PORT || 3000);
const MCP_URL = Bun.env.ELEV8_MCP_URL || "https://mcp.elev8-suite.com/sse";
const TOKEN = (Bun.env.ELEV8_MCP_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
const ORIGIN = Bun.env.ALLOWED_ORIGIN || "https://www.green-man.de";
const FIRMEN_TAG = (Bun.env.FIRMEN_TAG || "firmenunterkunft").toLowerCase();
const WEBHOOK = Bun.env.INQUIRY_WEBHOOK_URL || "";
const safeId = (v: string | undefined) => (v && /^[A-Za-z0-9\-_]{3,40}$/.test(v.trim()) ? v.trim() : "");
const GADS_ID = safeId(Bun.env.GADS_ID);
const GADS_LABEL = safeId(Bun.env.GADS_LABEL);
const GTM_ID = safeId(Bun.env.GTM_ID);
const CACHE_MS = 10 * 60 * 1000;
const Q_CACHE_MS = 60 * 60 * 1000;
const CENTER = { lat: 52.4227, lon: 10.7865 }; // Wolfsburg
const PAGE_PATH = "/firmenunterkuenfte-wolfsburg/";
const CANONICAL = "https://www.green-man.de" + PAGE_PATH;

function todayDE(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
}
function addDaysISO(s: string, n: number): string {
  return new Date(Date.parse(s + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
}

let client: Client | null = null;
let connecting: Promise<Client> | null = null;

class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

function describe(e: any): string {
  return [e?.name, e?.code, e?.message, e?.cause?.message].filter(Boolean).join(" | ").slice(0, 300);
}

function candidates(): Array<{ kind: "http" | "sse"; url: string }> {
  const base = new URL(MCP_URL);
  const alt = new URL(MCP_URL); alt.pathname = "/mcp";
  const out: Array<{ kind: "http" | "sse"; url: string }> = [
    { kind: "http", url: base.href },
    { kind: "http", url: alt.href },
    { kind: "sse", url: base.href },
  ];
  return out.filter((c, i) => out.findIndex((x) => x.kind === c.kind && x.url === c.url) === i);
}

async function connectWith(kind: "http" | "sse", url: string): Promise<Client> {
  const auth = { Authorization: "Bearer " + TOKEN };
  const transport: any = kind === "http"
    ? new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: auth } })
    : new SSEClientTransport(new URL(url), {
        requestInit: { headers: auth },
        eventSourceInit: { fetch: (u: any, init: any) => fetch(u, { ...init, headers: { ...(init?.headers || {}), ...auth } }) } as any,
      });
  const c = new Client({ name: "greenman-firmenunterkuenfte", version: "3.5.0" }, { capabilities: {} });
  transport.onclose = () => { console.error("MCP: Verbindung geschlossen"); client = null; };
  await c.connect(transport);
  return c;
}

let workingCandidate: { kind: "http" | "sse"; url: string } | null = null;

async function getClient(): Promise<Client> {
  if (!TOKEN) throw new HttpError(503, "ELEV8_MCP_TOKEN ist nicht gesetzt");
  if (client) return client;
  if (connecting) return connecting;
  connecting = (async () => {
    const list = workingCandidate ? [workingCandidate] : candidates();
    let last: any;
    for (const cand of list) {
      try {
        const c = await connectWith(cand.kind, cand.url);
        console.log("MCP: verbunden per", cand.kind, cand.url);
        workingCandidate = cand;
        client = c;
        return c;
      } catch (e) {
        last = e;
        console.error("MCP Verbindung fehlgeschlagen:", cand.kind, cand.url, describe(e));
      }
    }
    workingCandidate = null;
    throw last;
  })();
  try { return await connecting; } finally { connecting = null; }
}

async function tool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const c = await getClient();
      const r: any = await c.callTool({ name, arguments: args });
      const text = (r.content || []).filter((x: any) => x.type === "text").map((x: any) => x.text).join("\n");
      if (r.isError) throw new HttpError(502, "Elev8: " + text.slice(0, 300));
      try { return JSON.parse(text); } catch { return text; }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error("MCP-Fehler bei", name, "Versuch", attempt + 1, ":", describe(e));
      client = null;
      if (attempt === 1) throw new HttpError(502, "Elev8 nicht erreichbar");
    }
  }
}

function rows(x: any): any[] {
  if (Array.isArray(x)) return x;
  if (x && Array.isArray(x.results)) return x.results;
  if (x && Array.isArray(x.data)) return x.data;
  if (x && Array.isArray(x.listings)) return x.listings;
  if (x && Array.isArray(x.available)) return x.available;
  return [];
}

function tagNames(entry: any): string[] {
  const t = entry?.tags ?? entry?.listing_tags ?? [];
  return (Array.isArray(t) ? t : []).map((v: any) => String(typeof v === "string" ? v : v?.name ?? v?.tag ?? "").toLowerCase()).filter(Boolean);
}

function numberFromTag(tags: string[], re: RegExp): number | null {
  for (const t of tags) { const m = t.match(re); if (m) return Number(m[1]); }
  return null;
}

function collectImages(raw: any): Map<string, { thumb: string | null; images: string[] }> {
  const map = new Map<string, { thumb: string | null; seq: Array<[number, string]> }>();
  for (const r of rows(raw)) {
    const id = String(r.listing_id ?? r.id ?? "");
    if (!id) continue;
    const e = map.get(id) || { thumb: null, seq: [] };
    if (r.thumbnail_image_url && !e.thumb) e.thumb = r.thumbnail_image_url;
    const nested = r.images || r.photos || r.gallery;
    if (Array.isArray(nested)) {
      for (const i of nested) { const u = i?.image_url || i?.url; if (u) e.seq.push([Number(i?.sequence ?? i?.publish_sequence ?? e.seq.length), u]); }
    } else {
      const u = r.image_url || r.url;
      if (u) e.seq.push([Number(r.sequence ?? r.publish_sequence ?? e.seq.length), u]);
    }
    map.set(id, e);
  }
  const out = new Map<string, { thumb: string | null; images: string[] }>();
  for (const [id, e] of map) {
    const imgs = e.seq.sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((u, i, a) => a.indexOf(u) === i).slice(0, 12);
    out.set(id, { thumb: e.thumb || imgs[0] || null, images: imgs });
  }
  return out;
}

// ---------- Fragebogen (Schlafzimmer, Betten, Parken, Beschreibung) ----------
type QInfo = {
  sleeping: string | null; bedrooms: number | null; beds: number | null; bedsSuspect: boolean;
  parkingText: string | null; parking: number | null; parkingOnPremises: boolean | null; parkingHint: boolean;
  description: string | null; neighborhood: string | null; size: number | null; plz: string | null;
  checkin: string | null; checkout: string | null; linens: boolean; contactless: boolean;
};
const qCache = new Map<string, QInfo>();
let qAt = 0;
let qPromise: Promise<void> | null = null;

const clip = (s: any, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
function sentClip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const i = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "));
  return i > 120 ? cut.slice(0, i + 1) : cut.replace(/\s+\S*$/, "") + " …";
}
function ans(a: any): string {
  if (Array.isArray(a)) return a.map((x) => String(x)).join(", ");
  return a == null ? "" : String(a);
}
// Texte mit Zugangs- oder Zugangsdaten-Hinweisen werden nie ausgegeben
const SENSITIVE = /passwort|password|passwd|\bcode\b|\bpin\b|schl[uü]sselbox|lockbox|key ?box|wlan|wifi/i;
const publicText = (s: string): string | null => (s && !SENSITIVE.test(s) ? s : null);

function parseQ(list: any[]): QInfo {
  const info: QInfo = {
    sleeping: null, bedrooms: null, beds: null, bedsSuspect: false,
    parkingText: null, parking: null, parkingOnPremises: null, parkingHint: false,
    description: null, neighborhood: null, size: null, plz: null,
    checkin: null, checkout: null, linens: false, contactless: false,
  };
  const parkTexts: string[] = [];
  for (const r of list) {
    const q = String(r.question || "").toLowerCase().trim();
    const a = ans(r.answer).trim();
    const al = a.toLowerCase();
    if (r.subsection === "Indoor" && /bettw[aä]sche|handt[uü]ch|linen|towel/.test(al)) info.linens = true;
    if (r.subsection === "More" && /kontaktlos|contactless/.test(al)) info.contactless = true;
    if (q.includes("describe each bedroom") && a) info.sleeping = clip(a, 400);
    else if (q.includes("additional sleeping") && a) info.sleeping = clip((info.sleeping ? info.sleeping + ". " : "") + a, 400);
    else if ((q.includes("is parking provided") || q.includes("closest parking")) && a) parkTexts.push(clip(a, 200));
    else if (q === "describe the property" && a) info.description = publicText(sentClip(a, 700));
    else if (q === "describe the neighborhood" && a) info.neighborhood = publicText(sentClip(a, 500));
    else if (q === "property size" && a) { const n = parseFloat(a.replace(",", ".")); if (n >= 10 && n <= 2000) info.size = Math.round(n); }
    else if (q === "area code" && /^\d{5}$/.test(a)) info.plz = a;
    else if (q === "check-in time" && /^\d{1,2}:\d{2}/.test(a)) info.checkin = a.slice(0, 5);
    else if (q === "check-out time" && /^\d{1,2}:\d{2}/.test(a)) info.checkout = a.slice(0, 5);
    else if (r.section === "Amenities" && r.subsection === "Outdoor" && Array.isArray(r.answer) && r.answer.length) {
      const l = r.answer.map((x: any) => String(x).toLowerCase());
      if (l.some((x: string) => x.includes("parking on premises"))) info.parkingOnPremises = true;
      else if (l.some((x: string) => x.includes("parking"))) info.parkingOnPremises = false;
    }
  }
  if (parkTexts.length) info.parkingText = parkTexts.join(" ");
  // Aus Freitext nur abgeleitet: wird als Hinweis ("laut Objektdaten") gekennzeichnet, nie als gesicherte Zusage
  if (info.parkingOnPremises == null && info.parkingText) {
    const t = info.parkingText.toLowerCase();
    if (/parkpl[aä]tz|stellpl[aä]tz|parking|garage/.test(t) && !/\b(kein|keine|nicht|no)\b/.test(t) && /vor dem|am haus|am geb[aä]ude|auf dem grundst|im hof|direkt|on premises|garage/.test(t)) info.parkingHint = true;
  }
  if (info.sleeping) {
    const b = info.sleeping.match(/(\d+)\s*(?:bed ?rooms?|schlafzimmer|schlafr[aä]ume|rooms?|zimmer)\b/i);
    if (b) info.bedrooms = Number(b[1]);
    // Zahlen mit führenden Nullen (z. B. "000021 beds") sind Eingabefehler in Elev8
    if (/\b0{2,}\d+\s*(?:beds?|betten)/i.test(info.sleeping)) info.bedsSuspect = true;
    else {
      const be = info.sleeping.match(/(\d+)\s*(?:beds?|betten|einzelbetten|doppelbetten)\b/i);
      if (be) info.beds = Number(be[1]);
    }
  }
  if (info.parkingText) {
    const p = info.parkingText.match(/(\d+)\s*(?:stellpl[aä]tz\w*|parkpl[aä]tz\w*|parking|spots?|spaces?|cars?)/i);
    if (p) info.parking = Number(p[1]);
  }
  return info;
}

function refreshQuestionnaires(ids: string[]): Promise<void> {
  if (qPromise) return qPromise;
  qPromise = (async () => {
    const queue = [...ids];
    let ok = 0, fail = 0;
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift() as string;
        try {
          const r = await tool("get_listing_questionnaire", { listing_id: id, listing_name: "" });
          qCache.set(id, parseQ(rows(r)));
          ok++;
        } catch (e) { fail++; console.error("Fragebogen fehlgeschlagen", id, describe(e)); }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    qAt = Date.now();
    console.log("Fragebogen geladen:", ok, "ok,", fail, "Fehler");
  })().finally(() => { qPromise = null; });
  return qPromise;
}

let unitsCache: { at: number; data: any } | null = null;
let unitsLoading: Promise<any> | null = null;

function sleepingDe(sleeping: string | null, bedrooms: number | null, beds: number | null, suspect: boolean): string | null {
  const parts: string[] = [];
  if (bedrooms != null) parts.push(bedrooms + " Schlafzimmer");
  if (beds != null) parts.push(beds + (beds === 1 ? " Bett" : " Betten"));
  const simple = !sleeping || suspect || /^\s*\d+\s*(?:bed ?)?rooms?\s*(?:and|und|,)?\s*\d*\s*(?:beds?|betten)?\s*$/i.test(sleeping);
  if (simple) return parts.length ? parts.join(", ") : null;
  return sleeping;
}

async function fetchUnits() {
  const overview = await tool("get_listings_overview");
  const [tagsRaw, imagesRaw] = await Promise.all([
    tool("get_listing_tags").catch((e) => { console.error("Tags:", describe(e)); return []; }),
    tool("get_listing_images", { listing_id: "", listing_tag: "", listing_name: "" }).catch((e) => { console.error("Bilder:", describe(e)); return []; }),
  ]);
  const tagsById = new Map<string, string[]>();
  for (const r of rows(tagsRaw)) { const id = r.listing_id ?? r.id; if (id) tagsById.set(String(id), tagNames(r)); }
  const imgById = collectImages(imagesRaw);
  const active = rows(overview).filter((l: any) => l.status === undefined || l.status === 1);
  if (qCache.size === 0 || qPromise) {
    await refreshQuestionnaires(active.map((l: any) => String(l.listing_id))).catch((e) => console.error("Fragebogen:", describe(e)));
  } else if (Date.now() - qAt > Q_CACHE_MS) {
    refreshQuestionnaires(active.map((l: any) => String(l.listing_id))).catch((e) => console.error("Fragebogen:", describe(e)));
  }
  let units = active.map((l: any) => {
    const id = String(l.listing_id);
    const tags = tagsById.get(id) || [];
    const img = imgById.get(id);
    const q = qCache.get(id);
    const capacity = l.maximum_capacity ?? null;
    const bedrooms = numberFromTag(tags, /^(?:schlafzimmer|bedrooms?)[:\-_ ]?(\d+)$/) ?? q?.bedrooms ?? null;
    let beds = q?.beds ?? null;
    let suspect = !!q?.bedsSuspect;
    if (beds != null && capacity && beds > capacity + 2) { beds = null; suspect = true; }
    return {
      id,
      name: l.listing_name,
      city: l.city || null,
      plz: q?.plz ?? null,
      capacity,
      bedrooms,
      beds,
      sleeping: suspect ? null : q?.sleeping ?? null,
      sleeping_de: sleepingDe(q?.sleeping ?? null, bedrooms, beds, suspect),
      size: q?.size ?? null,
      checkin: q?.checkin ?? null,
      checkout: q?.checkout ?? null,
      linens: q?.linens ?? false,
      contactless: q?.contactless ?? false,
      description: q?.description ?? null,
      neighborhood: q?.neighborhood ?? null,
      parking: numberFromTag(tags, /^(?:parkplatz|parkplaetze|parking|stellplatz|stellplaetze)[:\-_ ]?(\d+)$/) ?? q?.parking ?? null,
      parking_text: q?.parkingText ?? null,
      parking_on_premises: q?.parkingOnPremises ?? null,
      parking_hint: q?.parkingHint ?? false,
      latitude: l.latitude ? Number(l.latitude) : null,
      longitude: l.longitude ? Number(l.longitude) : null,
      currency: l.currency || null,
      thumbnail: img?.thumb || null,
      images: img?.images || [],
      _tags: tags,
    };
  });
  const tagged = units.filter((u: any) => u._tags.includes(FIRMEN_TAG));
  const filtered = tagged.length > 0;
  if (filtered) units = tagged;
  const out = units.map(({ _tags, ...u }: any) => u);
  const data = {
    filter_tag: FIRMEN_TAG, filtered, updated_at: new Date().toISOString(), count: out.length,
    data_quality: {
      questionnaire_loaded: qCache.size > 0,
      bedrooms_known: out.filter((u: any) => u.bedrooms != null).length,
      beds_known: out.filter((u: any) => u.beds != null).length,
      parking_known: out.filter((u: any) => u.parking != null || u.parking_on_premises != null || u.parking_hint || u.parking_text).length,
      descriptions: out.filter((u: any) => u.description).length,
    },
    units: out,
  };
  unitsCache = { at: qCache.size > 0 ? Date.now() : Date.now() - CACHE_MS + 15_000, data };
  maybeFromPrice(out);
  return data;
}

// Zwischenspeicher mit Notbetrieb: veraltete Daten werden weiter geliefert, die Aktualisierung läuft im Hintergrund
async function loadUnits() {
  const c = unitsCache;
  if (c && Date.now() - c.at < CACHE_MS) return c.data;
  if (c) {
    if (!unitsLoading) unitsLoading = fetchUnits().catch((e) => { console.error("Aktualisierung:", describe(e)); return null; }).finally(() => { unitsLoading = null; });
    return c.data;
  }
  if (!unitsLoading) unitsLoading = fetchUnits().finally(() => { unitsLoading = null; });
  return unitsLoading;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function money(v: any): number | null {
  if (v == null) return null;
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v === "string") { const n = Number(v.replace(/[^0-9.\-]/g, "")); return isFinite(n) ? n : null; }
  if (typeof v === "object") return money(v.total ?? v.amount ?? v.value ?? v.gross);
  return null;
}

const availCache = new Map<string, { at: number; data: any }>();
async function searchFree(from: string, to: string) {
  const key = from + "|" + to;
  const c = availCache.get(key);
  if (c && Date.now() - c.at < 5 * 60_000) return c.data;
  const res = await tool("search_available_listings", { check_in_date: from, check_out_date: to, number_of_adults: 1 });
  const list = rows(res);
  console.log("Verfügbarkeit", key, "Treffer:", list.length, "more_available:", res?.more_available);
  const map = new Map<string, { price: number | null; bookable: boolean }>();
  for (const r of list) {
    const id = String(r.listing_id ?? r.id ?? "");
    if (id) map.set(id, { price: money(r.total_price), bookable: r.bookable !== false });
  }
  const data = { map, more: !!res?.more_available };
  availCache.set(key, { at: Date.now(), data });
  return data;
}

async function availability(url: URL) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const guests = Math.max(1, Math.min(100, Number(url.searchParams.get("guests") || 1) | 0));
  if (!DATE.test(from) || !DATE.test(to) || to <= from) throw new HttpError(400, "from und to im Format YYYY-MM-DD, to nach from");
  const [free, units] = await Promise.all([searchFree(from, to), loadUnits()]);
  const out = units.units.filter((u: any) => free.map.has(u.id) && (u.capacity ?? 0) >= 1)
    .map((u: any) => ({ id: u.id, bookable: free.map.get(u.id)!.bookable }));
  return { from, to, guests, available: out };
}

// ---------- Engine ----------
function hav(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// Adresssuche: Nominatim (höchstens 1 Anfrage pro Sekunde) mit Photon als Ersatz
let geoLast = 0;
let geoChain: Promise<any> = Promise.resolve();
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = geoChain.then(async () => {
    const wait = Math.max(0, geoLast + 1100 - Date.now());
    if (wait) await Bun.sleep(wait);
    geoLast = Date.now();
    return fn();
  });
  geoChain = run.catch(() => undefined);
  return run;
}
type Geo = { lat: number; lon: number; label: string };
async function viaNominatim(q: string): Promise<Geo | null> {
  const u = new URL("https://nominatim.openstreetmap.org/search");
  u.searchParams.set("format", "jsonv2");
  u.searchParams.set("limit", "1");
  u.searchParams.set("countrycodes", "de");
  u.searchParams.set("viewbox", "10.3,52.7,11.3,52.1");
  u.searchParams.set("q", q);
  const r = await fetch(u, { headers: { "User-Agent": "greenman-firmenunterkuenfte/3.5 (info@green-man.de)", "Accept-Language": "de" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("nominatim " + r.status);
  const j: any[] = await r.json();
  if (!j.length) return null;
  return { lat: Number(j[0].lat), lon: Number(j[0].lon), label: String(j[0].display_name).slice(0, 160) };
}
async function viaPhoton(q: string): Promise<Geo | null> {
  const u = new URL("https://photon.komoot.io/api/");
  u.searchParams.set("q", q);
  u.searchParams.set("limit", "1");
  u.searchParams.set("lang", "de");
  u.searchParams.set("lat", String(CENTER.lat));
  u.searchParams.set("lon", String(CENTER.lon));
  const r = await fetch(u, { headers: { "User-Agent": "greenman-firmenunterkuenfte/3.5 (info@green-man.de)" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("photon " + r.status);
  const j: any = await r.json();
  const f = j?.features?.[0];
  if (!f?.geometry?.coordinates) return null;
  const p = f.properties || {};
  const label = [p.name, [p.street, p.housenumber].filter(Boolean).join(" "), p.city || p.county].filter(Boolean).join(", ") || q;
  return { lat: Number(f.geometry.coordinates[1]), lon: Number(f.geometry.coordinates[0]), label: String(label).slice(0, 160) };
}
const geoCache = new Map<string, Geo>();
async function geocode(q: string): Promise<Geo> {
  const key = q.toLowerCase();
  const hit = geoCache.get(key);
  if (hit) return hit;
  let g: Geo | null = null;
  let failed = 0;
  try { g = await throttled(() => viaNominatim(q)); } catch (e) { failed++; console.error("Nominatim:", describe(e)); }
  if (!g || hav(g, CENTER) > 80) {
    try { const p = await viaPhoton(q); if (p && (!g || hav(p, CENTER) <= 80)) g = p; } catch (e) { failed++; console.error("Photon:", describe(e)); }
  }
  if (!g) {
    if (failed >= 2) throw new HttpError(502, "Adresssuche nicht erreichbar");
    throw new HttpError(422, "Arbeitsort nicht gefunden. Bitte Adresse oder Ort genauer angeben.");
  }
  if (hav(g, CENTER) > 80) throw new HttpError(422, "Der Arbeitsort liegt weit weg von Wolfsburg. Bitte Adresse prüfen.");
  geoCache.set(key, g);
  return g;
}

type Quote = { total: number; currency: string | null } | null;
const quoteCache = new Map<string, { at: number; v: Quote }>();
const quoteInflight = new Map<string, Promise<Quote>>();
function quote(id: string, from: string, to: string, guests: number): Promise<Quote> {
  const key = [id, from, to, guests].join("|");
  const c = quoteCache.get(key);
  if (c && Date.now() - c.at < 5 * 60_000) return Promise.resolve(c.v);
  const running = quoteInflight.get(key);
  if (running) return running;
  const p = (async () => {
    let v: Quote = null;
    try {
      const r = await tool("get_quote", { listing_id: id, check_in_date: from, check_out_date: to, number_of_adults: guests });
      const total = money(r?.total_price);
      if (total != null) v = { total, currency: r?.currency || r?.currency_code || null };
    } catch (e) { console.error("Quote fehlgeschlagen", id, describe(e)); }
    quoteCache.set(key, { at: Date.now(), v });
    return v;
  })().finally(() => { quoteInflight.delete(key); });
  quoteInflight.set(key, p);
  return p;
}

// "ab"-Preis aus echten Buchungsdaten: günstigster Preis pro Person und Nacht bei voller Belegung,
// Beispielzeitraum 4 Wochen ab heute + 14 Tage. Wird im Hintergrund berechnet und 6 Stunden gehalten.
let fromPrice: { at: number; v: { ppn: number; from: string; to: string; currency: string } | null } | null = null;
let fromPriceRunning = false;
function maybeFromPrice(units: any[]) {
  if (fromPriceRunning) return;
  if (fromPrice && Date.now() - fromPrice.at < 6 * 3600_000) return;
  fromPriceRunning = true;
  (async () => {
    const from = addDaysISO(todayDE(), 14), to = addDaysISO(from, 28);
    const free = await searchFree(from, to);
    const pool = units.filter((u) => (u.capacity || 0) >= 2 && free.map.get(u.id)?.bookable).slice(0, 36);
    const queue = [...pool];
    let best: number | null = null, cur = "EUR";
    const worker = async () => {
      while (queue.length) {
        const u = queue.shift();
        const q = await quote(u.id, from, to, u.capacity);
        if (q) { const ppn = q.total / u.capacity / 28; if (best == null || ppn < best) { best = ppn; cur = q.currency || u.currency || "EUR"; } }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    fromPrice = { at: Date.now(), v: best != null ? { ppn: Math.floor(best), from, to, currency: cur } : null };
    console.log("ab-Preis:", JSON.stringify(fromPrice.v));
  })().catch((e) => console.error("ab-Preis:", describe(e))).finally(() => { fromPriceRunning = false; });
}

type Cand = { id: string; name: string; capacity: number; eff: number; bedrooms: number; bedroomsEstimated: boolean; beds: number | null; sleeping: string | null; parking: number | null; parkingText: string | null; parkingOnPremises: boolean | null; parkingHint: boolean; dist: number; lat: number; lon: number; price: number | null; thumbnail: string | null; currency: string | null };

function assign(units: Cand[], persons: number): number[] {
  const g = units.map(() => 0);
  let left = persons;
  const order = units.map((_, i) => i).sort((a, b) => units[b].eff - units[a].eff);
  for (const i of order) { if (left > 0) { g[i] = 1; left--; } }
  while (left > 0) {
    let moved = false;
    for (const i of order) { if (left > 0 && g[i] < units[i].eff) { g[i]++; left--; moved = true; } }
    if (!moved) break;
  }
  return g;
}

function checkDates(from: string, to: string): number {
  if (!DATE.test(from) || !DATE.test(to)) throw new HttpError(400, "Bitte Einzug und Auszug angeben");
  if (from < todayDE()) throw new HttpError(400, "Der Einzug darf nicht in der Vergangenheit liegen.");
  if (to <= from) throw new HttpError(400, "Der Auszug muss nach dem Einzug liegen.");
  const nights = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  if (nights > 365) throw new HttpError(400, "Zeitraum zu lang (max. 365 Nächte)");
  return nights;
}

async function suggest(b: any) {
  const persons = Math.max(1, Math.min(60, Number(b.persons) | 0));
  const singleRooms = !!(b.single_rooms && b.single_rooms !== "false");
  const singleBeds = !!(b.single_beds && b.single_beds !== "false");
  const bedroomsReq = singleRooms ? persons : Math.max(1, Math.min(40, Number(b.bedrooms) | 0 || 1));
  const bedroomsNeeded = Math.min(bedroomsReq, persons);
  const perRoom = Math.max(1, Math.ceil(persons / bedroomsNeeded));
  const needParking = !!(b.parking && b.parking !== "false");
  const from = String(b.from || ""), to = String(b.to || "");
  const workplace = String(b.workplace || "").trim().slice(0, 200);
  if (!workplace) throw new HttpError(400, "Bitte Arbeitsort angeben");
  const nights = checkDates(from, to);

  const [wp, units, free] = await Promise.all([geocode(workplace), loadUnits(), searchFree(from, to)]);

  let anyEstimated = false;
  let skippedUnknown = 0;
  let skippedBeds = 0;
  const cands: Cand[] = [];
  for (const u of units.units) {
    if (!free.map.has(u.id) || !free.map.get(u.id)!.bookable) continue;
    if (!u.capacity || u.capacity < 2 || u.latitude == null || u.longitude == null) continue;
    const pos = { lat: u.latitude, lon: u.longitude };
    if (hav(pos, CENTER) > 40) continue;
    const est = u.bedrooms == null;
    if (est && perRoom < 2) { skippedUnknown++; continue; }
    const bedr = est ? Math.max(1, Math.ceil(u.capacity / 2)) : u.bedrooms;
    let eff = Math.min(u.capacity, bedr * perRoom);
    if (singleBeds) {
      const t = (u.sleeping || "").toLowerCase();
      const hasSingle = /single|twin|einzel/.test(t);
      const hasDouble = /double|queen|king|doppel/.test(t);
      if (u.beds == null || (hasDouble && !hasSingle)) { skippedBeds++; continue; }
      eff = Math.min(eff, u.beds);
    }
    cands.push({
      id: u.id, name: u.name, capacity: u.capacity, eff, bedrooms: bedr,
      bedroomsEstimated: est, beds: u.beds, sleeping: u.sleeping_de, parking: u.parking, parkingText: u.parking_text, parkingOnPremises: u.parking_on_premises, parkingHint: !!u.parking_hint,
      dist: hav(pos, wp), lat: pos.lat, lon: pos.lon,
      price: free.map.get(u.id)!.price, thumbnail: u.thumbnail, currency: u.currency,
    });
  }
  const baseNotes = [
    ...(!singleRooms && bedroomsReq > persons ? ["Mehr Schlafzimmer als Personen sind nicht nötig. Wir haben mit " + bedroomsNeeded + " Schlafzimmern gerechnet."] : []),
  ];
  const head = { workplace: wp, from, to, nights, persons, bedrooms: bedroomsNeeded, single_rooms: singleRooms, single_beds: singleBeds };
  if (!cands.length) return { ...head, proposals: [], notes: [...baseNotes, "Im Zeitraum ist nichts Passendes frei."] };
  const pool = cands.sort((a, b) => a.dist - b.dist).slice(0, 30);

  type Combo = { idx: number[]; score: number; dist: number; priceP: number | null; spread: number; empty: number };
  const combos: Combo[] = [];
  const maxK = Math.min(5, pool.length);
  const rec = (start: number, cur: number[], cap: number, bed: number) => {
    if (cur.length && cap >= persons && bed >= bedroomsNeeded) {
      const us = cur.map((i) => pool[i]);
      const dist = us.reduce((s, u) => s + u.dist, 0) / us.length;
      let spread = 0;
      for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) spread = Math.max(spread, hav(us[i], us[j]));
      const empty = cap - persons;
      const allPriced = us.every((u) => u.price != null);
      const priceTotal = allPriced ? us.reduce((s, u) => s + (u.price as number), 0) : null;
      const priceP = priceTotal != null ? priceTotal / persons / nights : null;
      let parkPenalty = 0;
      if (needParking) for (const u of us) parkPenalty += u.parkingOnPremises === true || (u.parking ?? 0) > 0 ? 0 : u.parkingHint ? 1 : u.parkingOnPremises === false ? 6 : 2;
      const score = dist + 4 * spread + 1.5 * empty + 3 * (us.length - 1) + (priceP != null ? priceP / 10 : 0) + parkPenalty;
      combos.push({ idx: [...cur], score, dist, priceP, spread, empty });
    }
    if (cur.length >= maxK) return;
    for (let i = start; i < pool.length; i++) {
      cur.push(i); rec(i + 1, cur, cap + pool[i].eff, bed + pool[i].bedrooms); cur.pop();
    }
  };
  rec(0, [], 0, 0);
  if (!combos.length) return { ...head, proposals: [], notes: [...baseNotes, "Für diese Teamgröße und Ihre Anforderungen gibt es im Zeitraum keine passende Kombination. Bitte Zeitraum oder Anforderungen anpassen oder direkt anfragen."] };

  const lists: Array<{ label: string; list: Combo[] }> = [
    { label: "Beste Gesamtlösung", list: [...combos].sort((a, b) => a.score - b.score) },
    { label: "Am nächsten zum Arbeitsort", list: [...combos].sort((a, b) => a.dist + 2 * a.spread - (b.dist + 2 * b.spread)) },
    { label: "Günstigster Preis", list: [...combos].sort((a, b) => (a.priceP ?? 1e9) - (b.priceP ?? 1e9) || a.score - b.score) },
  ];

  const pricing = new Map<string, Promise<{ us: Cand[]; guests: number[]; quotes: any[] } | null>>();
  const priceCombo = (c: Combo) => {
    const key = c.idx.join(",");
    let p = pricing.get(key);
    if (!p) {
      p = (async () => {
        const us = c.idx.map((i) => pool[i]);
        const guests = assign(us, persons);
        const quotes = await Promise.all(us.map((u, i) => quote(u.id, from, to, guests[i])));
        return quotes.some((q) => !q) ? null : { us, guests, quotes };
      })();
      pricing.set(key, p);
    }
    return p;
  };
  const seenPre = new Set<string>();
  const pre: Combo[] = [];
  for (const { list } of lists) for (const c of list.slice(0, 3)) { const k = c.idx.join(","); if (!seenPre.has(k)) { seenPre.add(k); pre.push(c); } }
  await Promise.all(pre.map(priceCombo));

  const used = new Set<string>();
  const proposals: any[] = [];
  for (const { label, list } of lists) {
    let tried = 0;
    for (const c of list) {
      const key = c.idx.join(",");
      if (used.has(key)) continue;
      if (++tried > 6) break;
      const pr = await priceCombo(c);
      if (!pr) continue;
      used.add(key);
      const { us, guests, quotes } = pr;
      const total = quotes.reduce((s, q) => s + q.total, 0);
      const currency = quotes[0].currency || us[0].currency || "EUR";
      const cap = us.reduce((s, u) => s + u.eff, 0);
      const bed = us.reduce((s, u) => s + u.bedrooms, 0);
      if (us.some((u) => u.bedroomsEstimated)) anyEstimated = true;
      proposals.push({
        label,
        total_price: Math.round(total * 100) / 100,
        currency,
        price_per_person: Math.round((total / persons) * 100) / 100,
        price_per_person_per_night: Math.round((total / persons / nights) * 100) / 100,
        nights,
        mean_distance_km: Math.round(c.dist * 10) / 10,
        spread_km: Math.round(c.spread * 10) / 10,
        capacity: cap,
        empty_beds: cap - persons,
        utilization: Math.round((persons / cap) * 100),
        bedrooms: bed,
        units: us.map((u, i) => ({
          id: u.id, name: u.name, guests: guests[i], capacity: u.capacity, bedrooms: u.bedrooms, bedrooms_estimated: u.bedroomsEstimated,
          rooms_used: Math.min(u.bedrooms, Math.ceil(guests[i] / perRoom)),
          beds: u.beds, sleeping: u.sleeping, parking: u.parking, parking_text: u.parkingText, parking_on_premises: u.parkingOnPremises, parking_hint: u.parkingHint,
          distance_km: Math.round(u.dist * 10) / 10, thumbnail: u.thumbnail, price: Math.round(quotes[i].total * 100) / 100,
        })),
      });
      break;
    }
  }
  return {
    ...head, per_room: perRoom, proposals,
    notes: [
      ...baseNotes,
      perRoom === 1 ? "Jede Person erhält ein eigenes Schlafzimmer." : "Pro Schlafzimmer höchstens " + perRoom + " Personen.",
      ...(singleBeds ? ["Für jede Person ist ein eigenes Bett vorhanden. Die Bettart (Einzel- oder Doppelbett) ist nicht überall hinterlegt, wir bestätigen sie bei der Anfrage."] : []),
      ...(skippedBeds ? ["Unterkünfte ohne Bettenangabe oder nur mit Doppelbetten wurden ausgelassen."] : []),
      "Entfernung als Luftlinie zum Arbeitsort.",
      ...(skippedUnknown ? ["Unterkünfte ohne hinterlegte Schlafzimmerzahl wurden für diese Anfrage nicht berücksichtigt."] : []),
      ...(anyEstimated ? ["Die Schlafzimmerzahl ist bei einigen Unterkünften geschätzt."] : []),
      ...(needParking ? ["Parkplatzangaben stammen aus den Objektdaten. Anzahl und Lage bestätigen wir bei der Anfrage."] : []),
      ...(free.more ? ["Es sind mehr Unterkünfte frei, als bepreist wurden. Die Auswahl kann unvollständig sein."] : []),
    ],
  };
}

// Preis für eine einzelne Unterkunft (Detailansicht)
async function unitPrice(url: URL) {
  const id = clean(url.searchParams.get("id"), 60);
  const from = url.searchParams.get("from") || "", to = url.searchParams.get("to") || "";
  const nights = checkDates(from, to);
  const d = await loadUnits();
  const u = d.units.find((x: any) => x.id === id);
  if (!u) throw new HttpError(404, "Unterkunft nicht gefunden");
  const guests = Math.max(1, Math.min(u.capacity || 1, Number(url.searchParams.get("guests") || 1) | 0 || 1));
  const free = await searchFree(from, to);
  const f = free.map.get(id);
  if (!f || !f.bookable) return { available: free.more ? null : false, nights, guests };
  const q = await quote(id, from, to, guests);
  if (!q) return { available: null, nights, guests };
  return {
    available: true, nights, guests,
    total: Math.round(q.total * 100) / 100,
    currency: q.currency || u.currency || "EUR",
    per_person_night: Math.round((q.total / guests / nights) * 100) / 100,
  };
}

function limiter(max: number) {
  const m = new Map<string, number[]>();
  return (ip: string): boolean => {
    const now = Date.now();
    const list = (m.get(ip) || []).filter((t) => now - t < 3600_000);
    list.push(now); m.set(ip, list);
    return list.length > max;
  };
}
const sLimited = limiter(30);
const pLimited = limiter(90);
const globalSearch = limiter(500); // alle Besucher zusammen, pro Stunde
let suggestActive = 0;

// ---------- Anfragen ----------
const limited = limiter(5);
const clean = (v: any, n: number) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, n);

function mailConfigured(): boolean {
  return !!(Bun.env.RESEND_API_KEY && (Bun.env.INQUIRY_EMAIL_TO || "").trim());
}

async function sendMail(d: any): Promise<boolean> {
  const to = (Bun.env.INQUIRY_EMAIL_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  const from = Bun.env.INQUIRY_EMAIL_FROM || "Green Man Anfragen <onboarding@resend.dev>";
  const lines = [
    "Neue Teamanfrage über die Firmenseite",
    "",
    "Firma: " + d.firma,
    "Ansprechperson: " + (d.name || "-"),
    "E-Mail: " + d.email,
    "Telefon: " + (d.telefon || "-"),
    "Zeitraum: " + d.zeitraum,
    "Teamgröße: " + d.teamgroesse,
    "Getrennte Schlafzimmer: " + (d.getrennte_schlafzimmer ? "ja" : "nein"),
    "Parkplätze: " + (d.parkplaetze ? "ja" : "nein"),
    "Anzahl Fahrzeuge: " + (d.fahrzeuge || "-"),
    "",
    "Gewählter Vorschlag: " + (d.vorschlag || "-"),
    "",
    "Nachricht: " + (d.nachricht || "-"),
  ];
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + Bun.env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, reply_to: d.email, subject: "Neue Teamanfrage: " + d.firma + " (" + d.teamgroesse + " Personen)", text: lines.join("\n") }),
  });
  if (!r.ok) { console.error("Resend:", r.status, (await r.text()).slice(0, 200)); return false; }
  return true;
}

const FALLBACK_MSG = "Die Anfrage kann gerade nicht gesendet werden. Bitte rufen Sie uns an unter +49 5361 1811190 oder schreiben Sie an info@green-man.de.";

async function inquiry(req: Request, ip: string) {
  const ct = req.headers.get("content-type") || "";
  let b: any = {};
  if (ct.includes("application/json")) b = await req.json().catch(() => ({}));
  else { const f = await req.formData().catch(() => null); if (f) f.forEach((v, k) => { b[k] = typeof v === "string" ? v : ""; }); }
  if (b.website) return { ok: true };
  if (limited(ip)) throw new HttpError(429, "Zu viele Anfragen. Bitte später erneut versuchen.");
  const d = {
    firma: clean(b.firma, 120), name: clean(b.name, 120), email: clean(b.email, 160), telefon: clean(b.telefon, 40),
    zeitraum: clean(b.zeitraum, 160), teamgroesse: Math.max(0, Number(b.teamgroesse) | 0),
    getrennte_schlafzimmer: !!(b.getrennte_schlafzimmer && b.getrennte_schlafzimmer !== "false"),
    parkplaetze: !!(b.parkplaetze && b.parkplaetze !== "false"),
    fahrzeuge: Math.max(0, Math.min(500, Number(b.fahrzeuge) | 0)) || null,
    nachricht: clean(b.nachricht, 2000),
    vorschlag: clean(b.vorschlag, 1500),
  };
  if (!d.firma || !d.zeitraum || d.teamgroesse < 1 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email))
    throw new HttpError(400, "Bitte Firma, E-Mail, Zeitraum und Teamgröße angeben");
  if (!WEBHOOK && !mailConfigured()) { console.error("Anfrage ohne Ziel: RESEND_API_KEY und INQUIRY_EMAIL_TO oder INQUIRY_WEBHOOK_URL setzen"); throw new HttpError(503, FALLBACK_MSG); }
  let okAny = false;
  if (WEBHOOK) {
    try {
      const r = await fetch(WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quelle: "firmenunterkuenfte-wolfsburg", eingang: new Date().toISOString(), ...d }) });
      if (r.ok) okAny = true; else console.error("Webhook:", r.status);
    } catch (e) { console.error("Webhook:", describe(e)); }
  }
  if (mailConfigured()) {
    try { if (await sendMail(d)) okAny = true; } catch (e) { console.error("Mail:", describe(e)); }
  }
  if (!okAny) throw new HttpError(502, FALLBACK_MSG);
  return { ok: true };
}

// ---------- Seite ----------
const esc = (s: any) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const KW: Record<string, string> = {
  bauleiter: "Für Bauleiter und Disponenten",
  disponenten: "Für Disponenten",
  monteure: "Für Monteurteams",
  handwerker: "Für Handwerksbetriebe",
  projektteams: "Für Projektteams",
  ingenieure: "Für Ingenieur- und Montageteams",
};

const FAQ: Array<[string, string]> = [
  ["Wie finde ich die passende Unterkunft für mein Team in Wolfsburg?", "Im Unterkunftsfinder auf dieser Seite geben Sie Arbeitsort, Personenzahl, Schlafzimmer und Zeitraum ein. Wir schlagen Ihnen die besten Kombinationen aus freien Unterkünften mit Totalpreis vor."],
  ["Wonach wählt der Finder die Unterkünfte aus?", "Nach Nähe zum Arbeitsort, möglichst voller Belegung der Wohnungen und Verfügbarkeit im gewählten Zeitraum. Auf Wunsch berücksichtigt er Parkplätze."],
  ["Ist der angezeigte Totalpreis verbindlich?", "Der Totalpreis stammt aus unserem Buchungssystem für den gewählten Zeitraum und die Personenzahl. Verbindlich wird er mit unserer Bestätigung."],
  ["Muss ich genaue Daten angeben?", "Für die Preisberechnung braucht der Finder Einzug und Auszug. In der Anfrage reicht ein ungefährer Zeitraum wie „ab April 2027, ca. acht Wochen“."],
  ["Gibt es Einzelzimmer, Einzelbetten und Parkplätze?", "Ja. Pro Unterkunft sehen Sie Schlafzimmer, Betten und Parkmöglichkeiten. Mit den Haken „Einzelzimmer“ und „Einzelbetten“ erhält jede Person ein eigenes Schlafzimmer und ein eigenes Bett. Anzahl und Lage der Parkplätze bestätigen wir bei der Anfrage."],
  ["Für wen sind die Unterkünfte gedacht?", "Für Bau- und Projektteams in Wolfsburg, besonders für Bauleiter und Disponenten, die Unterkünfte für mehrere Personen organisieren."],
];

function parkingLabel(u: any): string | null {
  if (u.parking) return u.parking + " Stellplätze";
  if (u.parking_on_premises === true) return "Parkplatz am Haus";
  if (u.parking_hint) return "Parkplatz laut Objektdaten";
  if (u.parking_on_premises === false) return "Parken in der Nähe";
  return u.parking_text ? "Parken in der Nähe" : null;
}

function unavailablePage(): string {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="20"><meta name="robots" content="noindex"><title>Einen Moment bitte | Green Man</title></head><body style="font-family:Helvetica,Arial,sans-serif;padding:32px;max-width:560px;margin:auto;color:#2b2623"><h1 style="color:#4a5a24">Einen Moment bitte</h1><p>Die Unterkunftsdaten werden gerade geladen. Die Seite lädt in wenigen Sekunden neu.</p><p>Direkt erreichen Sie uns unter <a href="tel:+4953611811190">+49 5361 1811190</a> oder <a href="mailto:info@green-man.de">info@green-man.de</a>.</p></body></html>`;
}

function renderPage(data: any, live: boolean, kw: string): string {
  const units: any[] = data.units.filter((u: any) => (u.capacity || 0) >= 2);
  const count = units.length;
  const totalCap = units.reduce((s: number, u: any) => s + (u.capacity || 0), 0);
  const nS = units.filter((u: any) => u.capacity <= 4).length;
  const nM = units.filter((u: any) => u.capacity >= 5 && u.capacity <= 8).length;
  const nL = units.filter((u: any) => u.capacity >= 9).length;
  const eyebrow = KW[kw] || "Für Bauleiter und Disponenten";
  const today = todayDE();
  const heroUnit = [...units].filter((u: any) => u.images && u.images[0]).sort((a: any, b: any) => b.images.length - a.images.length)[0];
  const heroImg = heroUnit ? heroUnit.images[0] : "";
  const fp = fromPrice?.v || null;
  const fpDate = fp ? new Date(fp.from + "T12:00:00Z").toLocaleDateString("de-DE", { day: "numeric", month: "long", timeZone: "UTC" }) : "";
  const fpMoney = fp ? new Intl.NumberFormat("de-DE", { style: "currency", currency: fp.currency, maximumFractionDigits: 0 }).format(fp.ppn) : "";

  const cardsSorted = [...units].sort((a: any, b: any) => (b.capacity || 0) - (a.capacity || 0) || String(a.name).localeCompare(String(b.name), "de"));
  const cards = cardsSorted.map((u: any) => {
    const park = u.parking_on_premises === true || (u.parking || 0) > 0 ? "1" : "0";
    const chips: string[] = [];
    if (u.bedrooms != null) chips.push(u.bedrooms + " Schlafzimmer");
    if (u.beds != null) chips.push(u.beds + (u.beds === 1 ? " Bett" : " Betten"));
    const pl = parkingLabel(u);
    if (pl) chips.push(pl);
    if (u.size) chips.push(u.size + " m²");
    const img = u.thumbnail
      ? `<img src="${esc(u.thumbnail)}" alt="${esc(u.name)} in Wolfsburg" width="400" height="300" loading="lazy" decoding="async">`
      : `<span class="noimg">Foto folgt</span>`;
    return `<article class="uc" data-id="${esc(u.id)}" data-cap="${u.capacity || 0}" data-park="${park}" data-name="${esc(String(u.name).toLowerCase())}"><button type="button" class="ucb" data-open="${esc(u.id)}" aria-label="Details und Fotos zu ${esc(u.name)} ansehen"><span class="uimg">${img}<span class="badge">bis ${u.capacity} Personen</span></span><span class="ub"><span class="un">${esc(u.name)}</span><span class="chips">${chips.map((c) => `<i>${esc(c)}</i>`).join("")}</span><span class="umore">Details und Fotos ›</span></span></button></article>`;
  }).join("\n");

  const mini = units.map((u: any) => {
    const ok = u.latitude != null && u.longitude != null && hav({ lat: u.latitude, lon: u.longitude }, CENTER) < 40;
    return { id: u.id, n: u.name, c: u.capacity, b: u.bedrooms, be: u.beds, pk: parkingLabel(u), la: ok ? u.latitude : null, lo: ok ? u.longitude : null, im: (u.images || []).slice(0, 6) };
  });
  const miniJson = JSON.stringify(mini).replace(/</g, "\\u003c");
  const trk = { on: !!(GTM_ID || GADS_ID), gtm: GTM_ID, adsId: GADS_ID, label: GADS_LABEL };
  const trkJson = JSON.stringify(trk);

  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": "https://www.green-man.de/#organization", name: "Green Man GmbH", url: "https://www.green-man.de/", email: "info@green-man.de", telephone: "+4953611811190",
        address: { "@type": "PostalAddress", streetAddress: "Alte Landstr. 31", postalCode: "38446", addressLocality: "Wolfsburg", addressCountry: "DE" } },
      { "@type": "WebSite", "@id": "https://www.green-man.de/#website", url: "https://www.green-man.de/", name: "Green Man", inLanguage: "de-DE" },
      { "@type": "WebPage", "@id": CANONICAL + "#webpage", url: CANONICAL, name: "Unterkünfte für Bau- und Projektteams in Wolfsburg", inLanguage: "de-DE", isPartOf: { "@id": "https://www.green-man.de/#website" }, about: { "@id": CANONICAL + "#service" }, dateModified: data.updated_at.slice(0, 10), breadcrumb: { "@id": CANONICAL + "#breadcrumb" } },
      { "@type": "Service", "@id": CANONICAL + "#service", name: "Unterkünfte für Bau- und Projektteams in Wolfsburg", serviceType: "Firmenunterkunft, Teamunterkunft, Monteurunterkunft", provider: { "@id": "https://www.green-man.de/#organization" }, areaServed: { "@type": "City", name: "Wolfsburg" }, audience: { "@type": "BusinessAudience", audienceType: "Bauunternehmen, Projektteams, Disponenten, Bauleiter" } },
      { "@type": "BreadcrumbList", "@id": CANONICAL + "#breadcrumb", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Startseite", item: "https://www.green-man.de/" },
        { "@type": "ListItem", position: 2, name: "Firmenunterkünfte Wolfsburg", item: CANONICAL } ] },
      { "@type": "FAQPage", mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) },
      { "@type": "ItemList", name: "Unterkünfte für Teams in Wolfsburg", numberOfItems: count,
        itemListElement: cardsSorted.map((u: any, i: number) => ({ "@type": "ListItem", position: i + 1, name: u.name,
          item: { "@type": "Accommodation", name: u.name, ...(u.capacity ? { occupancy: { "@type": "QuantitativeValue", maxValue: u.capacity } } : {}), ...(u.bedrooms != null ? { numberOfBedrooms: u.bedrooms } : {}), ...(u.beds != null ? { numberOfBeds: u.beds } : {}), ...(u.size ? { floorSize: { "@type": "QuantitativeValue", value: u.size, unitCode: "MTK" } } : {}), address: { "@type": "PostalAddress", addressLocality: "Wolfsburg", addressCountry: "DE" } } })) },
    ],
  };
  const ldJson = JSON.stringify(ld).replace(/</g, "\\u003c");
  const faqHtml = FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("\n");

  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Firmenunterkünfte Wolfsburg: Unterkünfte für Bau- und Projektteams | Green Man</title>
<meta name="description" content="Unterkünfte für Bau- und Projektteams in Wolfsburg: Arbeitsort, Personen und Schlafzimmer eingeben und passende Kombinationen mit Totalpreis erhalten. Jetzt anfragen.">
<link rel="canonical" href="${CANONICAL}">
<meta name="robots" content="${live ? "index, follow, max-snippet:-1, max-image-preview:large" : "noindex, nofollow"}">
<meta property="og:type" content="website">
<meta property="og:locale" content="de_DE">
<meta property="og:title" content="Unterkünfte für Bau- und Projektteams in Wolfsburg | Green Man">
<meta property="og:description" content="Passende Teamunterkünfte in Wolfsburg mit Schlafzimmern, Parkplätzen und Totalpreis.">
<meta property="og:url" content="${CANONICAL}">
${heroImg ? `<meta property="og:image" content="${esc(heroImg)}">` : ""}
<meta name="theme-color" content="#4a5a24">
<script type="application/ld+json">${ldJson}</script>
<script>
window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}
var TRK=${trkJson};
if(TRK.on){
  gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',wait_for_update:500});
  try{if(localStorage.getItem('gm_consent')==='granted'){gtag('consent','update',{ad_storage:'granted',ad_user_data:'granted',ad_personalization:'granted',analytics_storage:'granted'})}}catch(e){}
  if(TRK.gtm){(function(w,d,s,l,i){w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f)})(window,document,'script','dataLayer',TRK.gtm)}
  else if(TRK.adsId){var gs=document.createElement('script');gs.async=true;gs.src='https://www.googletagmanager.com/gtag/js?id='+TRK.adsId;document.head.appendChild(gs);gtag('js',new Date());gtag('config',TRK.adsId)}
}
function track(ev,p){
  p=p||{};
  try{
    if(TRK.gtm){var o={event:ev};for(var k in p)o[k]=p[k];dataLayer.push(o)}
    else if(TRK.adsId){gtag('event',ev,p);if(ev==='generate_lead'&&TRK.label){gtag('event','conversion',{send_to:TRK.adsId+'/'+TRK.label})}}
  }catch(e){}
}
</script>
<style>
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font-family:'Helvetica Neue',Arial,sans-serif;color:#2b2623;background:#fbfaf6;line-height:1.55;overflow-x:hidden}
h1,h2,h3{letter-spacing:-.02em;line-height:1.1;margin:0}
a{color:#4a5a24}
img{max-width:100%}
[hidden]{display:none !important}
.wrap{max-width:1200px;margin:0 auto;padding:0 32px}
.btn{display:inline-block;background:#9bbb4f;color:#2b2623;font-weight:600;text-decoration:none;padding:16px 26px;border-radius:10px;border:0;font:inherit;font-weight:600;cursor:pointer;text-align:center;transition:transform .15s,box-shadow .15s}
.btn:hover{transform:translateY(-1px);box-shadow:0 6px 18px rgba(0,0,0,.18)}
.btn.dark{background:#2b2623;color:#fff}
.btn.ghost{background:#fff;color:#2b2623;border:1px solid #2b2623}
header{padding:16px 0;background:#fbfaf6;position:relative;z-index:5}
header .wrap{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;padding:14px 28px;background:#ecebe4;border-radius:999px;max-width:1136px}
header a{color:#2b2623;text-decoration:none;margin-left:24px}
.logo{font-weight:700;font-size:24px;color:#4a5a24;margin:0}
.hero{background:#4a5a24;color:#fff;padding:96px 0 88px;position:relative;overflow:hidden}
.hero .bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.28}
.hero .wrap{position:relative}
.hero h1{font-size:clamp(32px,5vw,58px);max-width:780px;margin:12px 0 24px;overflow-wrap:anywhere}
.hero p{font-size:19px;max-width:620px;color:#eef2df;margin:0 0 28px}
.hero .cta{display:flex;flex-wrap:wrap;gap:16px 24px;align-items:center}
.hero .cta a.l{color:#fff}
.eyebrow{font-size:14px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#cfe08c}
.trust{background:#ecefdc;padding:28px 0}
.trust .wrap{display:flex;flex-wrap:wrap;gap:20px 48px;justify-content:space-between}
.trust div.k{flex:1 1 180px}
.trust strong{display:block;font-size:30px;letter-spacing:-.02em;color:#4a5a24}
.trust span{font-size:15px;color:#5a554e}
section{padding:72px 0}
h2{font-size:clamp(26px,4vw,40px);margin-bottom:16px}
.lead{font-size:18px;color:#5a554e;max-width:760px;margin:0 0 32px}
.panel{background:#fff;border-radius:24px;padding:32px;box-shadow:0 1px 2px rgba(43,38,35,.12)}
.row{display:flex;flex-wrap:wrap;gap:20px;margin-bottom:20px}
.field{flex:1 1 200px;display:flex;flex-direction:column;gap:8px;min-width:0}
label{font-weight:600;font-size:15px}
input[type=text],input[type=email],input[type=tel],input[type=number],input[type=date],textarea,select{font:inherit;font-size:16px;padding:12px 14px;border:1px solid #a39e94;border-radius:8px;background:#fff;width:100%;min-height:48px}
input[readonly]{background:#f1efe8;color:#5a554e}
input[type=date]{-webkit-appearance:none;appearance:none;display:block;min-width:0;max-width:100%;text-align:left}
input[type=date]::-webkit-date-and-time-value{text-align:left;min-height:1.4em}
input:focus,textarea:focus,button:focus,a:focus,summary:focus,select:focus{outline:3px solid #9bbb4f;outline-offset:1px}
.check{display:flex;align-items:center;gap:12px;min-height:44px;font-weight:400}
.check input{width:22px;height:22px;accent-color:#4a5a24;flex:none}
.checks{display:flex;flex-wrap:wrap;gap:4px 28px;margin-bottom:20px}
.quick{display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}
.quick button{font:inherit;font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid #a39e94;background:#fff;cursor:pointer}
.quick button:hover{background:#ecefdc}
.prog{height:6px;border-radius:99px;background:#e4e0d4;overflow:hidden;margin-top:14px}
.prog i{display:block;height:100%;width:30%;background:#9bbb4f;border-radius:99px;animation:slide 1.4s ease-in-out infinite}
@keyframes slide{0%{margin-left:-30%}100%{margin-left:100%}}
#results{margin-top:32px;display:flex;flex-direction:column;gap:24px}
.prop{background:#fff;border-radius:24px;padding:28px;box-shadow:0 1px 2px rgba(43,38,35,.12);border:1px solid #e4e0d4}
.prop .lab{font-size:13px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#4a5a24}
.prop .big{font-size:36px;font-weight:700;letter-spacing:-.02em;margin:6px 0 0}
.prop .tot{font-size:17px;color:#5a554e;margin:2px 0 6px}
.prop .meta{color:#5a554e;font-size:15px}
.pu{display:flex;flex-wrap:wrap;gap:16px;align-items:center;padding:16px 0;border-top:1px solid #e4e0d4;margin-top:16px}
.pu img{width:96px;height:72px;object-fit:cover;border-radius:8px;cursor:pointer}
.pu .nm{font-weight:600}
.pu .sm{font-size:14px;color:#5a554e}
.pu .lnk{background:none;border:0;padding:0;font:inherit;font-size:14px;color:#4a5a24;text-decoration:underline;cursor:pointer}
.pu .pr{margin-left:auto;font-weight:600}
.err{color:#9b1c1c;font-weight:600}
#map{height:380px;border-radius:24px;margin-top:32px;background:#e4e0d4;overflow:hidden;z-index:1}
.mapgate{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;height:100%;padding:24px;text-align:center;color:#3b3631;font-size:15px}
.maphint{font-size:14px;color:#5a554e;margin:8px 0 0}
.flt{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;margin-bottom:12px}
.chip{font:inherit;font-size:15px;padding:10px 16px;border-radius:999px;border:1px solid #a39e94;background:#fff;cursor:pointer;min-height:44px}
.chip.on{background:#2b2623;color:#fff;border-color:#2b2623}
.flt select{width:auto;min-height:44px;padding:8px 12px}
.flt .check{min-height:44px}
#u-count{color:#5a554e;font-size:15px;margin:0 0 16px}
.ugrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
.uc{background:#fff;border-radius:18px;box-shadow:0 1px 2px rgba(43,38,35,.12);overflow:hidden;border:1px solid #e4e0d4;transition:transform .15s,box-shadow .15s}
.uc:hover{transform:translateY(-2px);box-shadow:0 10px 26px rgba(43,38,35,.16)}
.ucb{display:block;width:100%;text-align:left;border:0;padding:0;background:none;font:inherit;color:inherit;cursor:pointer}
.uimg{display:block;position:relative;aspect-ratio:4/3;background:#e4e0d4}
.uimg img{width:100%;height:100%;object-fit:cover;display:block}
.noimg{display:flex;align-items:center;justify-content:center;height:100%;color:#5a554e}
.badge{position:absolute;left:12px;bottom:12px;background:rgba(43,38,35,.86);color:#fff;font-size:13px;font-weight:600;padding:6px 10px;border-radius:999px}
.ub{display:block;padding:16px 18px 18px}
.un{display:block;font-weight:700;font-size:18px;letter-spacing:-.01em;margin-bottom:8px}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chips i{font-style:normal;font-size:13px;background:#ecefdc;color:#3d4a1c;padding:4px 10px;border-radius:999px}
.umore{display:block;margin-top:12px;color:#4a5a24;font-weight:600;font-size:15px}
#u-more{display:block;margin:28px auto 0}
.um{position:fixed;inset:0;background:rgba(20,18,16,.72);z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;overscroll-behavior:contain}
.umb{background:#fff;border-radius:24px;max-width:1060px;width:100%;height:min(740px,calc(100vh - 48px));overflow:hidden;display:grid;grid-template-columns:1.1fr 1fr;position:relative}
.umg{background:#1d1a17;display:flex;flex-direction:column;min-height:0}
.umg .main{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#1d1a17;touch-action:pan-y}
.umg .main img{width:100%;height:100%;object-fit:cover;display:block}
.umg .main .cnt{position:absolute;left:12px;bottom:12px;background:rgba(0,0,0,.6);color:#fff;font-size:13px;padding:4px 10px;border-radius:999px}
.umg .nav{position:absolute;top:50%;transform:translateY(-50%);width:44px;height:44px;border-radius:999px;border:0;background:rgba(255,255,255,.88);font-size:26px;line-height:1;cursor:pointer}
.umg .nav.pv{left:12px}.umg .nav.nx{right:12px}
.umg .th{display:flex;gap:8px;padding:10px;overflow-x:auto;background:#1d1a17}
.umg .th button{flex:none;border:2px solid transparent;border-radius:8px;padding:0;background:none;cursor:pointer;opacity:.65}
.umg .th button.on{border-color:#9bbb4f;opacity:1}
.umg .th img{width:72px;height:54px;object-fit:cover;border-radius:6px;display:block}
.umi{overflow:auto;padding:28px 28px 24px;min-height:0}
.umi h3{font-size:28px;margin-right:48px}
.umi .sub{color:#5a554e;margin:6px 0 18px;font-size:15px}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0 0 20px;padding:0;list-style:none}
.facts li{background:#f6f5ee;border-radius:12px;padding:10px 12px;font-size:14px}
.facts b{display:block;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#4a5a24;margin-bottom:2px}
.umi h4{margin:20px 0 6px;font-size:16px}
.umi p{margin:0 0 8px;color:#3b3631;font-size:15px}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
.tags i{font-style:normal;font-size:13px;background:#ecefdc;color:#3d4a1c;padding:4px 10px;border-radius:999px}
.pc{background:#f6f5ee;border-radius:16px;padding:16px;margin:20px 0 0}
.pc .row{margin-bottom:12px;gap:12px}
.pc .out{margin-top:12px;font-weight:600}
.umcta{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}
.umx{position:absolute;top:14px;right:14px;z-index:3;width:44px;height:44px;border-radius:999px;border:0;background:rgba(255,255,255,.92);font-size:26px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)}
ol.steps{display:flex;flex-wrap:wrap;gap:24px;list-style:none;padding:0;margin:0}
ol.steps li{flex:1 1 260px;border-top:3px solid #4a5a24;padding-top:18px}
ol.steps h3{font-size:20px;margin-bottom:8px}
.band{background:#4a5a24}
.band .lead{color:#eef2df}
.form{background:#fbfaf6;border-radius:24px;padding:36px;max-width:760px}
.contact{color:#fff;margin:24px 0 0;font-size:17px}
.contact a{color:#fff;font-weight:600}
details{background:#fff;border-radius:12px;padding:18px 22px;margin-bottom:12px}
summary{font-weight:600;cursor:pointer}
details p{margin:12px 0 0;color:#5a554e}
.form details{background:transparent;padding:0;margin:0 0 20px}
.form details>summary{color:#4a5a24}
footer{background:#2b2623;color:#d8d4c8;padding:40px 0;font-size:15px}
footer .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:20px}
footer a{color:#d8d4c8;margin-left:20px}
.hp{position:absolute;left:-9999px}
.sticky{display:none}
.consent{position:fixed;left:16px;right:16px;bottom:16px;max-width:560px;background:#fff;border-radius:16px;padding:18px 20px;box-shadow:0 8px 30px rgba(0,0,0,.25);z-index:900;font-size:14px}
.consent .b{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}
.consent button{font:inherit;font-weight:600;padding:12px 18px;border-radius:10px;border:1px solid #2b2623;background:#fff;cursor:pointer}
.consent button.y{background:#2b2623;color:#fff}
@media (max-width:980px){.ugrid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:720px){
  .wrap{padding:0 18px}
  header{padding:10px 0}
  header .wrap{border-radius:20px;padding:12px 16px}
  header nav{display:flex;flex-wrap:wrap;gap:4px 16px;width:100%}
  header a{margin-left:0}
  .hero{padding:48px 0}
  .hero p{font-size:17px}
  .hero .btn{width:100%}
  .trust strong{font-size:24px}
  section{padding:44px 0}
  .lead{font-size:16px;margin-bottom:24px}
  .panel{padding:20px;border-radius:18px}
  .form{padding:20px;border-radius:18px}
  .field,.field[style]{flex:1 1 100% !important}
  .row{gap:16px}
  #f-btn,.form .btn.dark{width:100%}
  #map{height:300px;border-radius:18px}
  .prop{padding:18px;border-radius:18px}
  .prop .big{font-size:30px}
  .pu{align-items:flex-start}
  .pu .pr{margin-left:0;width:100%}
  .prop .btn{width:100%}
  footer{padding-bottom:96px}
  footer .wrap{flex-direction:column}
  footer a{display:block;margin:8px 0 0}
  .ugrid{grid-template-columns:1fr;gap:14px}
  .flt{gap:8px}
  .flt select{width:100%}
  .um{padding:0}
  .umb{grid-template-columns:1fr;border-radius:0;height:100%;max-height:100vh;overflow:auto;display:block}
  .umg{min-height:0}
  .umg .main{height:62vw;max-height:380px;flex:none}
  .umi{overflow:visible;padding:20px 18px 96px}
  .umi h3{font-size:24px}
  .umcta{position:fixed;left:0;right:0;bottom:0;margin:0;padding:10px 14px calc(10px + env(safe-area-inset-bottom));background:rgba(255,255,255,.97);box-shadow:0 -2px 12px rgba(0,0,0,.18);z-index:4}
  .umcta .btn{flex:1}
  .sticky{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:800;gap:10px;padding:10px 14px calc(10px + env(safe-area-inset-bottom));background:rgba(251,250,246,.96);box-shadow:0 -2px 12px rgba(0,0,0,.15)}
  .sticky a{flex:1;text-align:center;padding:14px;border-radius:10px;font-weight:600;text-decoration:none;background:#2b2623;color:#fff}
  .sticky a.p{background:#9bbb4f;color:#2b2623}
  .consent{bottom:84px;left:10px;right:10px}
}
</style>
</head>
<body>
<header><div class="wrap"><p class="logo">green:man</p>
<nav aria-label="Hauptnavigation"><a href="https://www.green-man.de/">Startseite</a><a href="#finder">Unterkunftsfinder</a><a href="#unterkuenfte">Unterkünfte</a><a href="#faq">Fragen</a></nav></div></header>
<main>
<div class="hero">${heroImg ? `<img class="bg" src="${esc(heroImg)}" alt="" fetchpriority="high" decoding="async">` : ""}<div class="wrap">
<div class="eyebrow">${esc(eyebrow)}</div>
<h1>Unterkünfte für Bau- und Projektteams in Wolfsburg</h1>
<p>Sie nennen uns Arbeitsort, Teamgröße und Schlafzimmer. Wir zeigen Ihnen passende Unterkünfte aus unseren ${count} Apartments und Häusern in Wolfsburg, mit Totalpreis.</p>
<div class="cta"><a class="btn" href="#anfrage">Unterkunft fürs Team anfragen</a><a class="l" href="#finder">Passende Unterkunft finden</a><a class="l" href="tel:+4953611811190">oder anrufen: +49 5361 1811190</a></div>
</div></div>

<div class="trust"><div class="wrap">
<div class="k"><strong>${count}</strong><span>Apartments und Häuser in Wolfsburg</span></div>
<div class="k"><strong>${totalCap}</strong><span>Gästeplätze insgesamt</span></div>
<div class="k"><strong>Direkt</strong><span>vom Vermieter Green Man, ohne Zwischenhändler</span></div>
${fp ? `<div class="k"><strong>ab ${esc(fpMoney)}</strong><span>pro Person und Nacht bei voller Belegung. Beispiel: 4 Wochen ab ${esc(fpDate)}</span></div>` : `<div class="k"><strong>Totalpreis</strong><span>sofort im Finder, für Ihren Zeitraum</span></div>`}
</div></div>

<section id="finder"><div class="wrap">
<h2>Unterkunftsfinder</h2>
<p class="lead">Geben Sie Ihren Arbeitsort und Ihren Bedarf ein. Der Finder wählt aus den freien Unterkünften die beste Kombination aus Nähe zum Arbeitsort und möglichst voller Belegung und zeigt den Totalpreis.</p>
<form id="finder-form" class="panel">
<div class="row">
<div class="field" style="flex:2 1 320px"><label for="f-work">Arbeitsort (Adresse oder Ort) *</label><input id="f-work" type="text" placeholder="z. B. Volkswagen Werk Wolfsburg" required>
<div class="quick" aria-label="Beispiele"><button type="button" data-w="Volkswagen Werk Wolfsburg">VW Werk</button><button type="button" data-w="Wolfsburg Hauptbahnhof">Hauptbahnhof</button><button type="button" data-w="Fallersleben, Wolfsburg">Fallersleben</button></div></div>
<div class="field" style="flex:1 1 140px"><label for="f-pers">Personen *</label><input id="f-pers" type="number" inputmode="numeric" min="1" max="60" value="4" required></div>
<div class="field" style="flex:1 1 140px"><label for="f-bed">Schlafzimmer *</label><input id="f-bed" type="number" inputmode="numeric" min="1" max="40" value="2" required></div>
</div>
<div class="row">
<div class="field"><label for="f-from">Einzug *</label><input id="f-from" type="date" min="${today}" required></div>
<div class="field"><label for="f-to">Auszug *</label><input id="f-to" type="date" min="${today}" required></div>
</div>
<div class="checks">
<label class="check"><input id="f-single" type="checkbox">Einzelzimmer: jede Person ein eigenes Schlafzimmer</label>
<label class="check"><input id="f-sbeds" type="checkbox">Einzelbetten nötig: jede Person ein eigenes Bett</label>
<label class="check"><input id="f-park" type="checkbox">Parkplatz benötigt</label>
</div>
<button class="btn dark" type="submit" id="f-btn">Vorschläge finden</button>
<p id="f-status" role="status" style="margin:16px 0 0;font-weight:600"></p>
<div class="prog" id="f-prog" hidden><i></i></div>
</form>
<div id="results" aria-live="polite"></div>
<div id="map" role="region" aria-label="Karte der Unterkünfte"><div class="mapgate"><div>Die Karte lädt Kartendaten von OpenStreetMap. Dabei wird Ihre IP-Adresse an diesen Dienst übertragen.</div><button type="button" class="btn dark" id="map-load">Karte anzeigen</button></div></div>
<p class="maphint">Karte: grüne Punkte sind unsere Unterkünfte. Nach der Suche sind die vorgeschlagenen Unterkünfte gelb, Ihr Arbeitsort ist dunkel.</p>
</div></section>

<section id="unterkuenfte" style="padding-top:0"><div class="wrap">
<h2>Alle Teamunterkünfte in Wolfsburg</h2>
<p class="lead">Green Man vermietet ${count} Apartments und Häuser in Wolfsburg. Tippen Sie auf eine Unterkunft für alle Fotos, Ausstattung, Beschreibung und den Preis für Ihren Zeitraum.</p>
<div class="flt" role="group" aria-label="Unterkünfte filtern">
<button type="button" class="chip on" data-size="all">Alle (${count})</button>
<button type="button" class="chip" data-size="s">Bis 4 Personen (${nS})</button>
<button type="button" class="chip" data-size="m">5 bis 8 Personen (${nM})</button>
<button type="button" class="chip" data-size="l">Ab 9 Personen (${nL})</button>
<label class="check"><input id="u-park" type="checkbox">Parkplatz am Haus</label>
<select id="u-sort" aria-label="Sortierung"><option value="cap">Größte zuerst</option><option value="capa">Kleinste zuerst</option><option value="name">Name A bis Z</option></select>
</div>
<p id="u-count" role="status"></p>
<div class="ugrid" id="ugrid">
${cards}
</div>
<button type="button" class="btn dark" id="u-more" hidden>Weitere Unterkünfte anzeigen</button>
</div></section>

<section id="ablauf" style="padding-top:0"><div class="wrap">
<h2>So läuft die Anfrage</h2>
<ol class="steps">
<li><h3>1. Bedarf eingeben</h3><p>Arbeitsort, Personen, Schlafzimmer, Zeitraum.</p></li>
<li><h3>2. Vorschlag wählen</h3><p>Sie sehen die besten Kombinationen mit Totalpreis.</p></li>
<li><h3>3. Anfrage senden</h3><p>Wir bestätigen und organisieren den Einzug zum gewünschten Termin.</p></li>
</ol></div></section>

<section id="anfrage" class="band"><div class="wrap">
<h2 style="color:#fff">Unterkunft fürs Team anfragen</h2>
<p class="lead">Vier Angaben reichen. Ein ungefährer Zeitraum wie „ab April 2027, ca. acht Wochen“ genügt. Haben Sie oben einen Vorschlag oder eine Unterkunft gewählt, ist sie hier schon eingetragen.</p>
<form class="form" id="anfrage-form">
<div class="row"><div class="field"><label for="firma">Firma *</label><input id="firma" name="firma" type="text" autocomplete="organization" required></div>
<div class="field"><label for="email">E-Mail *</label><input id="email" name="email" type="email" autocomplete="email" required></div></div>
<div class="row"><div class="field" style="flex:2 1 280px"><label for="zeit">Zeitraum (ungefähr) *</label><input id="zeit" name="zeitraum" type="text" placeholder="z. B. ab April 2027, ca. acht Wochen" required></div>
<div class="field" style="flex:1 1 140px"><label for="team">Teamgröße *</label><input id="team" name="teamgroesse" type="number" inputmode="numeric" min="1" required></div></div>
<details id="more"><summary>Weitere Angaben (optional)</summary>
<div class="row" style="margin-top:16px"><div class="field"><label for="name">Ansprechperson</label><input id="name" name="name" type="text" autocomplete="name"></div>
<div class="field"><label for="tel">Telefon</label><input id="tel" name="telefon" type="tel" autocomplete="tel"></div></div>
<label class="check"><input type="checkbox" name="getrennte_schlafzimmer" value="ja">Getrennte Schlafzimmer</label>
<label class="check"><input type="checkbox" name="parkplaetze" value="ja">Parkplätze für Fahrzeuge</label>
<div class="field" style="margin-top:12px;max-width:260px"><label for="fz">Anzahl Fahrzeuge</label><input id="fz" name="fahrzeuge" type="number" inputmode="numeric" min="0" max="500"></div>
<div class="field" style="margin-top:12px"><label for="msg">Nachricht</label><textarea id="msg" name="nachricht" rows="4"></textarea></div>
</details>
<input type="hidden" name="vorschlag" id="vorschlag">
<div class="hp" aria-hidden="true"><label>Nicht ausfüllen<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
<p id="vorschlag-info" style="font-size:15px;color:#4a5a24;font-weight:600"></p>
<p style="font-size:14px;color:#5a554e">Mit dem Absenden stimmen Sie der Verarbeitung Ihrer Angaben laut <a href="https://www.green-man.de/datenschutz">Datenschutzerklärung</a> zu.</p>
<button class="btn dark" type="submit">Unterkunft fürs Team anfragen</button>
<p id="form-msg" role="status" style="font-weight:600;margin:16px 0 0"></p>
</form>
<p class="contact">Lieber direkt sprechen? <a href="tel:+4953611811190">+49 5361 1811190</a> oder <a href="mailto:info@green-man.de">info@green-man.de</a></p>
</div></section>

<section id="faq"><div class="wrap">
<h2>Häufige Fragen zu Teamunterkünften in Wolfsburg</h2>
${faqHtml}
<p style="color:#5a554e;font-size:14px">Stand: ${esc(new Date(data.updated_at).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" }))}</p>
</div></section>
</main>
<footer><div class="wrap"><div style="font-weight:700;font-size:20px;color:#fff">green:man</div>
<div><span>Green Man GmbH, Alte Landstr. 31, 38446 Wolfsburg</span><a href="mailto:info@green-man.de">info@green-man.de</a><a href="tel:+4953611811190">+49 5361 1811190</a><a href="https://www.green-man.de/impressum">Impressum</a><a href="https://www.green-man.de/datenschutz">Datenschutz</a></div></div></footer>
<div class="sticky"><a href="tel:+4953611811190">Anrufen</a><a class="p" href="#anfrage">Anfragen</a></div>
<script type="application/json" id="units-data">${miniJson}</script>
<script>
(function(){
function $(id){return document.getElementById(id)}
function h(t,a,k){var e=document.createElement(t);for(var x in (a||{})){if(x==='class')e.className=a[x];else e.setAttribute(x,a[x])}(k||[]).forEach(function(c){if(c!=null)e.append(c)});return e}
var UNITS=[];try{UNITS=JSON.parse($('units-data').textContent)}catch(e){}
var UN={};UNITS.forEach(function(u){UN[u.id]=u});

function pad(n){return n<10?'0'+n:''+n}
function iso(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function addDays(s,n){var p=s.split('-');var d=new Date(Number(p[0]),Number(p[1])-1,Number(p[2])+n);return iso(d)}
var today=iso(new Date());
var fFrom=$('f-from'),fTo=$('f-to');
function syncDates(){
  fFrom.min=today;
  if(fFrom.value&&fFrom.value<today)fFrom.value='';
  var minTo=fFrom.value?addDays(fFrom.value,1):addDays(today,1);
  fTo.min=minTo;
  if(fTo.value&&fTo.value<minTo)fTo.value='';
}
if(!fFrom.value){fFrom.value=addDays(today,14);fTo.value=addDays(today,42)}
syncDates();
fFrom.addEventListener('change',syncDates);
fTo.addEventListener('change',syncDates);
fFrom.addEventListener('input',syncDates);
fTo.addEventListener('input',syncDates);

var fPers=$('f-pers'),fBed=$('f-bed'),fSingle=$('f-single');
function syncRooms(){
  if(fSingle.checked){fBed.value=fPers.value;fBed.readOnly=true}
  else{fBed.readOnly=false}
}
fSingle.addEventListener('change',syncRooms);
fPers.addEventListener('input',syncRooms);
fPers.addEventListener('change',syncRooms);
Array.prototype.forEach.call(document.querySelectorAll('.quick button'),function(b){b.addEventListener('click',function(){$('f-work').value=b.getAttribute('data-w');$('f-work').focus()})});

function money(n,c){try{return new Intl.NumberFormat('de-DE',{style:'currency',currency:c||'EUR',maximumFractionDigits:0}).format(n)}catch(e){return Math.round(n)+' '+(c||'EUR')}}
function dde(s){var p=s.split('-');return p[2]+'.'+p[1]+'.'+p[0]}
function parkTxt(u){if(u.parking)return u.parking+' Stellplätze';if(u.parking_on_premises===true)return 'Parkplatz am Haus';if(u.parking_hint)return 'Parkplatz laut Objektdaten';if(u.parking_on_premises===false)return 'Parken in der Nähe';return u.parking_text?'Parken in der Nähe':null}

var grid=$('ugrid'),cards=[].slice.call(grid.children),PAGE=12,shown=PAGE,fs='all',fp=false,so='cap';
function ncap(c){return Number(c.getAttribute('data-cap'))}
function apply(){
  var list=cards.filter(function(c){
    var n=ncap(c);
    if(fs==='s'&&n>4)return false;
    if(fs==='m'&&(n<5||n>8))return false;
    if(fs==='l'&&n<9)return false;
    if(fp&&c.getAttribute('data-park')!=='1')return false;
    return true;
  });
  list.sort(function(a,b){
    var na=ncap(a),nb=ncap(b);
    if(so==='cap'&&na!==nb)return nb-na;
    if(so==='capa'&&na!==nb)return na-nb;
    return a.getAttribute('data-name')<b.getAttribute('data-name')?-1:1;
  });
  cards.forEach(function(c){c.hidden=true});
  list.forEach(function(c,i){grid.appendChild(c);c.hidden=i>=shown});
  var vis=Math.min(shown,list.length);
  $('u-count').textContent=list.length?(vis+' von '+list.length+' Unterkünften'):'Keine Unterkunft mit diesen Filtern. Bitte Filter ändern.';
  var more=$('u-more');
  more.hidden=list.length<=shown;
  more.textContent='Weitere Unterkünfte anzeigen ('+(list.length-shown)+' übrig)';
}
Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(b){
  b.addEventListener('click',function(){
    Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(x){x.classList.remove('on')});
    b.classList.add('on');fs=b.getAttribute('data-size');shown=PAGE;apply();
  });
});
$('u-park').addEventListener('change',function(){fp=this.checked;shown=PAGE;apply()});
$('u-sort').addEventListener('change',function(){so=this.value;shown=PAGE;apply()});
$('u-more').addEventListener('click',function(){shown+=PAGE;apply()});
apply();

var ov=null,lastFocus=null,keyH=null;
function closeUnit(){
  if(!ov)return;
  ov.remove();ov=null;document.body.style.overflow='';document.documentElement.style.overflow='';
  if(keyH){document.removeEventListener('keydown',keyH);keyH=null}
  if(lastFocus&&lastFocus.focus){try{lastFocus.focus()}catch(e){}}
}
function inquireUnit(name,extra){
  var txt='Unterkunft: '+name+(extra?' · '+extra:'');
  $('vorschlag').value=txt;
  $('vorschlag-info').textContent='Gewählt: '+txt;
  closeUnit();
  track('select_unit',{unit:name});
  $('anfrage').scrollIntoView({behavior:'smooth'});
  $('firma').focus({preventScroll:true});
}
function openUnit(id,start){
  var u=UN[id];if(!u)return;
  closeUnit();
  lastFocus=document.activeElement;
  var imgs=(u.im||[]).slice();
  var idx=start||0;
  var priceNote='';
  ov=h('div',{class:'um',role:'dialog','aria-modal':'true','aria-label':u.n});
  var box=h('div',{class:'umb'});
  var x=h('button',{type:'button',class:'umx','aria-label':'Schließen'},['×']);
  x.addEventListener('click',closeUnit);
  var g=h('div',{class:'umg'});
  var main=h('div',{class:'main'});
  var im=h('img',{alt:u.n+' in Wolfsburg'});
  var cnt=h('span',{class:'cnt'});
  var pv=h('button',{type:'button',class:'nav pv','aria-label':'Vorheriges Foto'},['‹']);
  var nx=h('button',{type:'button',class:'nav nx','aria-label':'Nächstes Foto'},['›']);
  var th=h('div',{class:'th'});
  function showImg(){
    if(!imgs.length){im.removeAttribute('src');cnt.textContent='';return}
    im.src=imgs[idx];cnt.textContent=(idx+1)+' / '+imgs.length;
    Array.prototype.forEach.call(th.children,function(b,i){b.classList.toggle('on',i===idx)});
  }
  function buildThumbs(){
    th.textContent='';
    imgs.forEach(function(src,i){
      var b=h('button',{type:'button','aria-label':'Foto '+(i+1)},[h('img',{src:src,alt:'',loading:'lazy',width:'72',height:'54'})]);
      b.addEventListener('click',function(){idx=i;showImg()});
      th.append(b);
    });
    th.hidden=imgs.length<2;pv.hidden=nx.hidden=imgs.length<2;
  }
  pv.addEventListener('click',function(){idx=(idx+imgs.length-1)%imgs.length;showImg()});
  nx.addEventListener('click',function(){idx=(idx+1)%imgs.length;showImg()});
  var tx=0;
  main.addEventListener('touchstart',function(e){tx=e.changedTouches[0].clientX},{passive:true});
  main.addEventListener('touchend',function(e){var d=e.changedTouches[0].clientX-tx;if(Math.abs(d)>40&&imgs.length>1){idx=d<0?(idx+1)%imgs.length:(idx+imgs.length-1)%imgs.length;showImg()}},{passive:true});
  main.append(im,pv,nx,cnt);g.append(main,th);
  buildThumbs();showImg();
  var info=h('div',{class:'umi'});
  info.append(h('h3',{},[u.n]));
  var sub=h('p',{class:'sub'},['Wolfsburg · bis '+u.c+' Personen']);
  info.append(sub);
  var factsBox=h('ul',{class:'facts'});
  var extra=h('div',{});
  info.append(factsBox,extra);
  function fact(l,v){if(v!=null&&v!=='')factsBox.append(h('li',{},[h('b',{},[l]),v]))}
  function drawFacts(d){
    factsBox.textContent='';
    fact('Personen','bis '+(d.capacity||u.c));
    fact('Schlafzimmer',d.bedrooms!=null?String(d.bedrooms):(u.b!=null?String(u.b):null));
    fact('Betten',d.beds!=null?String(d.beds):(u.be!=null?String(u.be):null));
    fact('Fläche',d.size?d.size+' m²':null);
    fact('Parken',d.capacity?parkTxt(d):u.pk);
    fact('Check-in',d.checkin?'ab '+d.checkin+' Uhr':null);
    fact('Check-out',d.checkout?'bis '+d.checkout+' Uhr':null);
  }
  drawFacts({});
  extra.append(h('p',{},['Details werden geladen …']));
  var pc=h('div',{class:'pc'});
  pc.append(h('strong',{},['Preis für Ihren Zeitraum']));
  var r1=h('div',{class:'row',style:'margin-top:10px'});
  var pf=h('input',{type:'date',id:'pc-from','aria-label':'Einzug'}),pt=h('input',{type:'date',id:'pc-to','aria-label':'Auszug'}),pg=h('input',{type:'number',min:'1',max:String(u.c||1),id:'pc-g','aria-label':'Personen'});
  pf.min=today;pf.value=fFrom.value;pt.value=fTo.value;pt.min=pf.value?addDays(pf.value,1):addDays(today,1);
  pg.value=Math.min(Number(fPers.value)||1,u.c||1);
  pf.addEventListener('change',function(){pt.min=pf.value?addDays(pf.value,1):addDays(today,1);if(pt.value&&pt.value<pt.min)pt.value=''});
  r1.append(h('div',{class:'field'},[h('label',{},['Einzug']),pf]),h('div',{class:'field'},[h('label',{},['Auszug']),pt]),h('div',{class:'field',style:'flex:0 1 110px'},[h('label',{},['Personen']),pg]));
  var pb=h('button',{type:'button',class:'btn ghost'},['Preis prüfen']);
  var out=h('div',{class:'out',role:'status'});
  pb.addEventListener('click',function(){
    if(!pf.value||!pt.value||pf.value<today||pt.value<=pf.value){out.className='out err';out.textContent='Bitte Einzug ab heute und späteren Auszug wählen.';return}
    out.className='out';out.textContent='Preis wird geprüft …';pb.disabled=true;
    fetch('/api/preis?id='+encodeURIComponent(id)+'&from='+pf.value+'&to='+pt.value+'&guests='+(Number(pg.value)||1))
    .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
    .then(function(x){
      pb.disabled=false;
      if(!x.ok){out.className='out err';out.textContent=x.j.error||'Das hat nicht geklappt.';return}
      var j=x.j;
      if(j.available===true){out.className='out';out.textContent='Frei. '+money(j.per_person_night,j.currency)+' pro Person und Nacht, Total '+money(j.total,j.currency)+' für '+j.nights+' Nächte und '+j.guests+(j.guests===1?' Person.':' Personen.');priceNote=dde(pf.value)+' bis '+dde(pt.value)+', '+j.guests+' Pers., Total '+money(j.total,j.currency);track('unit_price',{unit:u.n,value:j.total,currency:j.currency})}
      else if(j.available===false){out.className='out err';out.textContent='In diesem Zeitraum leider nicht frei. Fragen Sie uns nach Alternativen.'}
      else{out.className='out';out.textContent='Verfügbarkeit bitte direkt anfragen.'}
    }).catch(function(){pb.disabled=false;out.className='out err';out.textContent='Das hat nicht geklappt. Bitte erneut versuchen.'});
  });
  pc.append(r1,pb,out);
  info.append(pc);
  var cta=h('div',{class:'umcta'});
  var ask=h('button',{type:'button',class:'btn'},['Diese Unterkunft anfragen']);
  ask.addEventListener('click',function(){inquireUnit(u.n,priceNote)});
  var call=h('a',{class:'btn ghost',href:'tel:+4953611811190'},['Anrufen']);
  cta.append(ask,call);
  info.append(cta);
  box.append(x,g,info);ov.append(box);
  ov.addEventListener('click',function(e){if(e.target===ov)closeUnit()});
  keyH=function(e){
    if(e.key==='Escape'){closeUnit();return}
    if(e.key==='ArrowRight'&&imgs.length>1&&document.activeElement.tagName!=='INPUT'){idx=(idx+1)%imgs.length;showImg()}
    if(e.key==='ArrowLeft'&&imgs.length>1&&document.activeElement.tagName!=='INPUT'){idx=(idx+imgs.length-1)%imgs.length;showImg()}
    if(e.key==='Tab'&&ov){
      var f=[].slice.call(ov.querySelectorAll('a[href],button:not([disabled]),input,select,textarea')).filter(function(n){return !n.hidden&&n.offsetParent!==null});
      if(!f.length)return;
      var first=f[0],last=f[f.length-1];
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
      else if(!ov.contains(document.activeElement)){e.preventDefault();first.focus()}
    }
  };
  document.addEventListener('keydown',keyH);
  document.body.append(ov);document.body.style.overflow='hidden';document.documentElement.style.overflow='hidden';x.focus();
  track('unit_open',{unit:u.n});
  fetch('/api/unit?id='+encodeURIComponent(id)).then(function(r){return r.ok?r.json():null}).then(function(d){
    if(!d||!ov)return;
    if(d.images&&d.images.length>imgs.length){imgs=d.images.slice();if(idx>=imgs.length)idx=0;buildThumbs();showImg()}
    sub.textContent='Wolfsburg'+(d.plz?' · '+d.plz:'')+' · bis '+d.capacity+' Personen';
    drawFacts(d);
    extra.textContent='';
    if(d.sleeping_de){extra.append(h('h4',{},['Schlafen']),h('p',{},[d.sleeping_de]))}
    var tags=[];
    if(d.linens)tags.push('Bettwäsche und Handtücher inklusive');
    if(d.contactless)tags.push('Kontaktloser Check-in');
    if(tags.length){var t=h('div',{class:'tags'});tags.forEach(function(s){t.append(h('i',{},[s]))});extra.append(h('h4',{},['Gut zu wissen']),t)}
    if(d.description){extra.append(h('h4',{},['Die Unterkunft']),h('p',{},[d.description]))}
    if(d.neighborhood){extra.append(h('h4',{},['Lage']),h('p',{},[d.neighborhood]))}
    if(d.parking_text){extra.append(h('h4',{},['Parken']),h('p',{},[d.parking_text]),h('p',{style:'font-size:13px;color:#5a554e'},['Anzahl und Lage der Parkplätze bestätigen wir bei der Anfrage.']))}
    if(!extra.children.length)extra.append(h('p',{},['Weitere Angaben erhalten Sie gern auf Anfrage.']));
  }).catch(function(){if(extra)extra.textContent=''});
}
document.addEventListener('click',function(e){
  var o=e.target.closest&&e.target.closest('[data-open]');
  if(o){openUnit(o.getAttribute('data-open'));return}
  var a=e.target.closest&&e.target.closest('a[href]');
  if(a){var hr=a.getAttribute('href')||'';
    if(hr.indexOf('tel:')===0)track('phone_click',{});
    else if(hr.indexOf('mailto:')===0)track('email_click',{});
  }
});

/* Karte: wird erst nach Klick geladen (Datenschutz) */
var map=null,ml={},wm=null,pending=null,hi=[],mapLoading=false;
function initMap(){
  if(map||!window.L)return;
  $('map').textContent='';
  map=L.map('map',{scrollWheelZoom:false}).setView([52.4227,10.7865],11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'© OpenStreetMap'}).addTo(map);
  UNITS.forEach(function(u){
    if(u.la==null)return;
    var m=L.circleMarker([u.la,u.lo],{radius:6,color:'#4a5a24',fillColor:'#9bbb4f',fillOpacity:.9,weight:2}).addTo(map);
    var b=h('button',{type:'button','data-open':u.id,style:'background:none;border:0;padding:0;color:#4a5a24;text-decoration:underline;cursor:pointer;font:inherit'},['Details ansehen']);
    m.bindPopup(h('div',{},[h('strong',{},[u.n]),h('br'),'bis '+u.c+' Personen',h('br'),b]));
    ml[u.id]=m;
  });
}
function highlight(p,res){
  if(!map){pending={p:p,res:res};return}
  hi.forEach(function(m){m.setStyle({radius:6,fillColor:'#9bbb4f'})});hi=[];
  var pts=[];
  if(res.workplace&&res.workplace.lat!=null){
    if(wm)map.removeLayer(wm);
    wm=L.circleMarker([res.workplace.lat,res.workplace.lon],{radius:10,color:'#fff',fillColor:'#2b2623',fillOpacity:1,weight:3}).addTo(map);
    wm.bindPopup('Arbeitsort');pts.push([res.workplace.lat,res.workplace.lon]);
  }
  p.units.forEach(function(u){var m=ml[u.id];if(m){m.setStyle({radius:10,fillColor:'#f6bb12'});m.bringToFront();hi.push(m);pts.push(m.getLatLng())}});
  if(pts.length)map.fitBounds(pts,{padding:[40,40],maxZoom:14});
}
function loadMap(){
  if(mapLoading)return;mapLoading=true;
  var btn=$('map-load');if(btn){btn.disabled=true;btn.textContent='Karte wird geladen …'}
  var l=document.createElement('link');l.rel='stylesheet';l.href='https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';document.head.appendChild(l);
  var s=document.createElement('script');s.src='https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
  s.onload=function(){initMap();if(pending){var q=pending;pending=null;highlight(q.p,q.res)}};
  s.onerror=function(){mapLoading=false;if(btn){btn.disabled=false;btn.textContent='Karte anzeigen'}};
  document.head.appendChild(s);
}
$('map-load').addEventListener('click',loadMap);

function pick(p,res){
  var names=p.units.map(function(u){return u.name+' ('+u.guests+' Pers.)'}).join(', ');
  var extra=(res.single_rooms?' · Einzelzimmer':'')+(res.single_beds?' · Einzelbetten':'');
  var txt=p.label+': '+names+'. Total '+money(p.total_price,p.currency)+' für '+res.nights+' Nächte, Ø '+p.mean_distance_km+' km zu '+res.workplace.label.split(',')[0]+extra;
  $('vorschlag').value=txt;
  $('vorschlag-info').textContent='Gewählter Vorschlag: '+txt;
  $('zeit').value=dde(res.from)+' bis '+dde(res.to);
  $('team').value=res.persons;
  var cb=document.querySelectorAll('#anfrage-form input[type=checkbox]');
  cb[0].checked=res.bedrooms>1;cb[1].checked=$('f-park').checked;
  if(res.single_beds&&!$('msg').value)$('msg').value='Einzelbetten gewünscht.';
  if(cb[0].checked||cb[1].checked||$('msg').value)$('more').open=true;
  highlight(p,res);
  track('select_proposal',{label:p.label,value:p.total_price,currency:p.currency});
  $('anfrage').scrollIntoView({behavior:'smooth'});
  $('firma').focus({preventScroll:true});
}
function render(res){
  var box=$('results');box.textContent='';
  if(!res.proposals.length){
    box.append(h('p',{class:'lead'},[(res.notes||[]).join(' ')||'Keine passende Kombination gefunden.']));
    return;
  }
  res.proposals.forEach(function(p){
    var card=h('div',{class:'prop'});
    card.append(h('div',{class:'lab'},[p.label]));
    card.append(h('div',{class:'big'},[money(p.price_per_person_per_night,p.currency)+' pro Person und Nacht']));
    card.append(h('div',{class:'tot'},['Total '+money(p.total_price,p.currency)+' für '+res.nights+' Nächte']));
    card.append(h('div',{class:'meta'},[p.units.length+(p.units.length===1?' Unterkunft':' Unterkünfte')+' · Ø '+p.mean_distance_km+' km zum Arbeitsort · '+p.utilization+' % Belegung']));
    p.units.forEach(function(u){
      var row=h('div',{class:'pu'});
      if(u.thumbnail){row.append(h('img',{src:u.thumbnail,alt:u.name+' in Wolfsburg',loading:'lazy',decoding:'async',width:'96',height:'72','data-open':u.id}))}
      var info=h('div',{});
      info.append(h('div',{class:'nm'},[u.name]));
      info.append(h('div',{class:'sm'},[u.guests+(u.guests===1?' Person':' Personen')+' · '+u.rooms_used+' von '+u.bedrooms+(u.bedrooms_estimated?' (geschätzt)':'')+(u.bedrooms===1?' Schlafzimmer':' Schlafzimmern')+' belegt'+(u.beds!=null?' · '+u.beds+' Betten':'')+' · '+(parkTxt(u)||'Parken auf Anfrage')+' · '+u.distance_km+' km']));
      info.append(h('button',{type:'button',class:'lnk','data-open':u.id},['Fotos und Details']));
      row.append(info);
      row.append(h('div',{class:'pr'},[money(u.price,p.currency)]));
      card.append(row);
    });
    var b=h('button',{class:'btn',type:'button'},['Diesen Vorschlag anfragen']);
    b.style.marginTop='16px';
    b.addEventListener('click',function(){pick(p,res)});
    card.append(b);
    box.append(card);
  });
  if(res.notes&&res.notes.length){box.append(h('p',{class:'meta',style:'color:#5a554e;font-size:14px'},[res.notes.join(' ')]))}
  highlight(res.proposals[0],res);
}
var stepTimer=null;
function stopProg(){if(stepTimer){clearInterval(stepTimer);stepTimer=null}$('f-prog').hidden=true}
$('finder-form').addEventListener('submit',function(e){
  e.preventDefault();
  var st=$('f-status'),btn=$('f-btn');
  syncDates();syncRooms();
  if(!fFrom.value||!fTo.value||fFrom.value<today||fTo.value<=fFrom.value){
    st.className='err';st.textContent='Bitte einen Einzug ab heute und einen späteren Auszug wählen.';return;
  }
  var steps=['Arbeitsort wird gesucht …','Freie Unterkünfte werden geprüft …','Beste Kombinationen werden berechnet …','Preise werden abgefragt …','Gleich fertig …'];
  var si=0;
  st.className='';st.textContent=steps[0];btn.disabled=true;$('results').textContent='';$('f-prog').hidden=false;
  stepTimer=setInterval(function(){si=Math.min(si+1,steps.length-1);st.textContent=steps[si]},4500);
  track('finder_search',{persons:Number(fPers.value),bedrooms:Number(fBed.value),single_rooms:fSingle.checked,single_beds:$('f-sbeds').checked});
  fetch('/api/suggest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workplace:$('f-work').value,persons:Number(fPers.value),bedrooms:Number(fBed.value),from:fFrom.value,to:fTo.value,parking:$('f-park').checked,single_rooms:fSingle.checked,single_beds:$('f-sbeds').checked})})
  .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
  .then(function(x){stopProg();btn.disabled=false;if(!x.ok){st.className='err';st.textContent=x.j.error||'Das hat nicht geklappt.';return}st.className='';st.textContent=x.j.proposals.length?'Das sind unsere Vorschläge für '+x.j.persons+' Personen:':'Dafür haben wir im Zeitraum keinen passenden Vorschlag.';render(x.j);track('finder_results',{count:x.j.proposals.length})})
  .catch(function(){stopProg();btn.disabled=false;st.className='err';st.textContent='Das hat nicht geklappt. Bitte versuchen Sie es erneut.'});
});

var f=$('anfrage-form'),m=$('form-msg');
f.addEventListener('submit',function(e){
  e.preventDefault();
  var d=new FormData(f),o={};d.forEach(function(v,k){o[k]=v});
  m.className='';m.textContent='Wird gesendet …';
  fetch('/api/anfrage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(o)})
  .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
  .then(function(x){if(x.ok){track('generate_lead',{team_size:Number(o.teamgroesse)||0});f.reset();$('vorschlag-info').textContent='';m.textContent='Danke, Ihre Anfrage ist eingegangen. Wir melden uns mit passenden Unterkünften.'}else{m.className='err';m.textContent=x.j.error||'Das hat nicht geklappt. Bitte versuchen Sie es erneut.'}})
  .catch(function(){m.className='err';m.textContent='Das hat nicht geklappt. Bitte rufen Sie uns an: +49 5361 1811190'});
});

if(TRK.on){
  var st2=null;try{st2=localStorage.getItem('gm_consent')}catch(e){}
  if(!st2){
    var bar=h('div',{class:'consent',role:'dialog','aria-label':'Datenschutz'});
    bar.append(h('div',{},['Wir messen mit Google, ob unsere Anzeigen Anfragen bringen. Das geschieht nur mit Ihrer Einwilligung. Details in der ',h('a',{href:'https://www.green-man.de/datenschutz'},['Datenschutzerklärung']),'.']));
    var bs=h('div',{class:'b'});
    var yes=h('button',{type:'button',class:'y'},['Akzeptieren']);
    var no=h('button',{type:'button'},['Ablehnen']);
    yes.onclick=function(){try{localStorage.setItem('gm_consent','granted')}catch(e){}gtag('consent','update',{ad_storage:'granted',ad_user_data:'granted',ad_personalization:'granted',analytics_storage:'granted'});bar.remove()};
    no.onclick=function(){try{localStorage.setItem('gm_consent','denied')}catch(e){}bar.remove()};
    bs.append(yes,no);bar.append(bs);document.body.append(bar);
  }
}
})();
</script>
</body>
</html>`;
}

const cors = (req: Request): Record<string, string> => {
  const o = req.headers.get("origin");
  return o && o === ORIGIN ? { "Access-Control-Allow-Origin": o, Vary: "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } : {};
};

Bun.serve({
  port: PORT,
  idleTimeout: 120,
  maxRequestBodySize: 64 * 1024,
  async fetch(req) {
    const url = new URL(req.url);
    const h = { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", ...cors(req) };
    const json = (code: number, obj: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(obj), { status: code, headers: { ...h, ...extra } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    try {
      const ip = (req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
      const host = (req.headers.get("host") || "").toLowerCase();
      const live = host.endsWith("green-man.de");
      if (url.pathname === "/healthz") return new Response("ok");
      if (req.method === "GET" && url.pathname === "/robots.txt")
        return new Response(live ? "User-agent: *\nAllow: /\n" : "User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain" } });
      if (req.method === "GET" && url.pathname === "/") return Response.redirect(PAGE_PATH, 302);
      if (req.method === "GET" && (url.pathname === PAGE_PATH || url.pathname === PAGE_PATH.slice(0, -1))) {
        let data: any;
        try { data = await loadUnits(); } catch (e) {
          console.error("Seite ohne Daten:", describe(e));
          return new Response(unavailablePage(), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Retry-After": "30", "Cache-Control": "no-store" } });
        }
        const kw = (url.searchParams.get("kw") || "").toLowerCase().replace(/[^a-z]/g, "");
        const cc = data.data_quality?.questionnaire_loaded ? "public, max-age=60" : "no-store";
        return new Response(renderPage(data, live, kw), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cc, ...(live ? {} : { "X-Robots-Tag": "noindex, nofollow" }) } });
      }
      if (req.method === "GET" && url.pathname === "/api") return json(200, { service: "greenman-firmenunterkuenfte", version: "3.5.0", endpoints: ["GET /api/units", "GET /api/unit?id=", "GET /api/preis?id=&from=&to=&guests=", "GET /api/availability?from=&to=&guests=", "POST /api/suggest", "POST /api/anfrage"], elev8_configured: !!TOKEN, inquiry_target: { email: mailConfigured(), webhook: !!WEBHOOK }, tracking: { ads: !!GADS_ID, label: !!GADS_LABEL, gtm: !!GTM_ID }, cache: { units_age_s: unitsCache ? Math.round((Date.now() - unitsCache.at) / 1000) : null, from_price: fromPrice?.v || null } });
      if (req.method === "GET" && url.pathname === "/api/units") return json(200, await loadUnits(), { "Cache-Control": "public, max-age=60" });
      if (req.method === "GET" && url.pathname === "/api/unit") {
        const d = await loadUnits();
        const u = d.units.find((x: any) => x.id === clean(url.searchParams.get("id"), 60));
        if (!u) throw new HttpError(404, "Unterkunft nicht gefunden");
        return json(200, u, { "Cache-Control": "public, max-age=60" });
      }
      if (req.method === "GET" && url.pathname === "/api/preis") {
        if (pLimited(ip)) throw new HttpError(429, "Zu viele Preisabfragen. Bitte später erneut versuchen.");
        return json(200, await unitPrice(url), { "Cache-Control": "no-store" });
      }
      if (req.method === "GET" && url.pathname === "/api/availability") return json(200, await availability(url));
      if (req.method === "POST" && url.pathname === "/api/suggest") {
        if (sLimited(ip)) throw new HttpError(429, "Zu viele Suchanfragen. Bitte später erneut versuchen.");
        if (globalSearch("all")) throw new HttpError(429, "Gerade sehr viele Suchanfragen. Bitte rufen Sie uns an: +49 5361 1811190");
        if (suggestActive >= 4) throw new HttpError(503, "Gerade viele Suchanfragen. Bitte in einer Minute erneut versuchen.");
        const b = await req.json().catch(() => ({}));
        suggestActive++;
        try { return json(200, await suggest(b), { "Cache-Control": "no-store" }); } finally { suggestActive--; }
      }
      if (req.method === "POST" && url.pathname === "/api/anfrage") {
        const r = await inquiry(req, ip);
        const wantsHtml = !(req.headers.get("content-type") || "").includes("json") && (req.headers.get("accept") || "").includes("text/html");
        if (wantsHtml) return new Response("<!doctype html><meta charset=utf-8><title>Danke</title><p style=\"font-family:sans-serif;padding:2rem\">Danke, Ihre Anfrage ist eingegangen. Wir melden uns mit passenden Unterkünften.</p>", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
        return json(200, r);
      }
      return json(404, { error: "nicht gefunden" });
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message });
      console.error(e);
      return json(500, { error: "Interner Fehler" });
    }
  },
});
console.log("läuft auf", PORT);
// Sofort beim Start laden, danach alle 2 Minuten prüfen und bei Bedarf im Hintergrund aktualisieren
setTimeout(() => { loadUnits().catch((e) => console.error("Start:", describe(e))); }, 1000);
setInterval(() => {
  if (unitsCache && !unitsLoading && Date.now() - unitsCache.at > CACHE_MS - 2 * 60_000) {
    unitsLoading = fetchUnits().catch((e) => { console.error("Aktualisierung:", describe(e)); return null; }).finally(() => { unitsLoading = null; });
  }
}, 2 * 60_000);
