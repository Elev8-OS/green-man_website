// Start-Datei: legt eine Schicht um den bestehenden Server (main.ts + index.tsx):
//  - zweisprachige Seiten /de/ und /en/ (Übersetzung, hreflang, Kanonische URL)
//  - Anfrage-Mail mit Vorschlag, Elev8-Preisen, Angebotslink und signiertem Buchungslink
//  - Bestätigungsseite /buchen, die in Elev8 eine Anfrage (Reservierung im Status Inquiry) anlegt
// Variablen (zusätzlich zu den bestehenden): SIGNING_SECRET (für Buchungslinks, mind. 24 Zeichen)
import { createHash, createHmac, timingSafeEqual, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DE_PATH, EN_PATH, Lang, localizeHead, translateJson, translatePage } from "./i18n.ts";

const LEGACY = "/firmenunterkuenfte-wolfsburg/";
const env = (k: string) => (Bun.env[k] || "").trim();
const esc = (s: any) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (s: any, n: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f\-]{32,40}$/i;
const money = (n: any, c = "EUR") => { try { return new Intl.NumberFormat("de-DE", { style: "currency", currency: c || "EUR" }).format(Number(n)); } catch { return n + " " + c; } };
const dde = (s: string) => { const p = s.split("-"); return p[2] + "." + p[1] + "." + p[0]; };

// ---------- Übersetzte Unterkunftstexte (optional, Datei units_en.json) ----------
type UnitEn = { h?: string; description?: string; neighborhood?: string; parking_text?: string };
let UNITS_EN: Record<string, UnitEn> = {};
try { UNITS_EN = JSON.parse(readFileSync(new URL("./units_en.json", import.meta.url), "utf8")); } catch { /* keine Übersetzungen vorhanden */ }
const sha = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

function translateUnit(u: any): any {
  if (!u || typeof u !== "object") return u;
  const t = UNITS_EN[u.id];
  const o = { ...u };
  if (t) {
    if (t.description && (!t.h || t.h === sha(String(u.description || "")))) o.description = t.description;
    if (t.neighborhood && o.neighborhood) o.neighborhood = t.neighborhood;
    if (t.parking_text && o.parking_text) o.parking_text = t.parking_text;
  }
  if (typeof o.sleeping_de === "string") {
    o.sleeping_de = o.sleeping_de
      .replace(/(\d+) Schlafzimmer/g, (_m: string, n: string) => n + (n === "1" ? " bedroom" : " bedrooms"))
      .replace(/(\d+) Betten/g, "$1 beds").replace(/\b1 Bett\b/g, "1 bed")
      .replace(/Wohnzimmer/g, "Living room").replace(/Schlaf+t?zimmer/g, "Bedroom").replace(/Galerie/g, "Gallery").replace(/Küche/g, "Kitchen");
  }
  return o;
}

// ---------- Elev8 (MCP) ----------
async function mcpCall(name: string, args: Record<string, unknown>): Promise<any> {
  const token = env("ELEV8_MCP_TOKEN");
  if (!token) throw new Error("ELEV8_MCP_TOKEN fehlt");
  const url = env("ELEV8_MCP_URL") || "https://mcp.elev8-suite.com/sse";
  const base = new URL(url); const alt = new URL(url); alt.pathname = "/mcp";
  const auth = { Authorization: "Bearer " + token };
  const tries: Array<["http" | "sse", string]> = [["http", base.href], ["http", alt.href], ["sse", base.href]];
  let last: any;
  for (const [kind, u] of tries) {
    const c = new Client({ name: "greenman-buchung", version: "1.0.0" }, { capabilities: {} });
    try {
      const transport: any = kind === "http"
        ? new StreamableHTTPClientTransport(new URL(u), { requestInit: { headers: auth } })
        : new SSEClientTransport(new URL(u), { requestInit: { headers: auth }, eventSourceInit: { fetch: (x: any, init: any) => fetch(x, { ...init, headers: { ...(init?.headers || {}), ...auth } }) } as any });
      await c.connect(transport);
      const r: any = await c.callTool({ name, arguments: args });
      const text = (r.content || []).filter((x: any) => x.type === "text").map((x: any) => x.text).join("\n");
      await c.close().catch(() => {});
      if (r.isError) throw new Error(text.slice(0, 400));
      try { return JSON.parse(text); } catch { return text; }
    } catch (e: any) {
      last = e; await c.close().catch(() => {});
      if (!/(connect|fetch failed|SSE|404|405|ECONN|Not Found|Streamable|ENOTFOUND|timeout)/i.test(String(e?.message || ""))) throw e;
    }
  }
  throw last;
}

// ---------- Signierte Links ----------
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
function secret(): string { const s = env("SIGNING_SECRET"); return s.length >= 24 ? s : ""; }
function sign(payload: object): string {
  const body = b64u(JSON.stringify(payload));
  return body + "." + createHmac("sha256", secret()).update(body).digest("base64url");
}
function verify(token: string): any | null {
  if (!secret()) return null;
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  const exp = createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(exp);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); return p && p.exp > Date.now() ? p : null; } catch { return null; }
}

// ---------- Hilfen ----------
const buckets = new Map<string, number[]>();
function limited(key: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now(); const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now); buckets.set(key, arr); return arr.length > max;
}
const langOf = (req: Request): Lang => ((req.headers.get("x-lang") || "").toLowerCase() === "en" ? "en" : "de");
const originOf = (req: Request) => {
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0].trim();
  const proto = host.startsWith("localhost") ? "http" : "https";
  return proto + "://" + host;
};
const FALLBACK = { de: "Die Anfrage kann gerade nicht gesendet werden. Bitte rufen Sie uns an unter +49 5361 1811190 oder schreiben Sie an info@green-man.de.", en: "Your enquiry cannot be sent right now. Please call us on +49 5361 1811190 or write to info@green-man.de." };
const J = (code: number, obj: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(obj), { status: code, headers: { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", ...extra } });
const HTMLR = (body: string, code = 200) => new Response(body, { status: code, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" } });

// ---------- Client-Zusatz (Sprache, Vorschlags-Daten, Deep-Links) ----------
function clientScript(lang: Lang): string {
  return `<script>(function(){
var L='${lang}';var last=null;var _f=window.fetch;
function kw(){try{return (new URLSearchParams(location.search).get('kw')||'').replace(/[^a-z0-9_-]/gi,'').slice(0,40)}catch(e){return ''}}
function meta(b){
  var v=b.vorschlag||'';var m=null;
  try{
    if(last&&last.proposals){for(var i=0;i<last.proposals.length;i++){var p=last.proposals[i];if(v.indexOf(p.label+': ')===0){
      m={mode:'proposal',from:last.from,to:last.to,persons:last.persons,bedrooms:last.bedrooms,workplace:(last.workplace&&last.workplace.label)||'',total:p.total_price,currency:p.currency,units:p.units.map(function(u){return{id:u.id,name:u.name,guests:u.guests,price:u.price}})};break}}}
    if(!m&&/^(Unterkunft|Accommodation): /.test(v)){
      var nm=v.replace(/^(Unterkunft|Accommodation): /,'').split(' · ')[0];
      var un=(window.UNITS||[]).filter(function(u){return u.n===nm})[0];
      var d=v.match(/(\\d{2})\\.(\\d{2})\\.(\\d{4}) \\S+ (\\d{2})\\.(\\d{2})\\.(\\d{4}), (\\d+) /);
      if(un){m={mode:'unit',units:[{id:un.id,name:un.n,guests:d?Number(d[7]):undefined}]};if(d){m.from=d[3]+'-'+d[2]+'-'+d[1];m.to=d[6]+'-'+d[5]+'-'+d[4]}}
    }
  }catch(e){}
  return m;
}
window.fetch=function(u,o){
  var url=typeof u==='string'?u:((u&&u.url)||'');o=o||{};
  if(url.indexOf('/api/')===0){
    var hd=Object.assign({},o.headers||{});hd['X-Lang']=L;o.headers=hd;
    if(url.indexOf('/api/anfrage')===0&&typeof o.body==='string'){try{var b=JSON.parse(o.body);b.lang=L;b.kw=kw();b.meta=meta(b);o.body=JSON.stringify(b)}catch(e){}}
  }
  var p=_f.call(window,u,o);
  if(url.indexOf('/api/suggest')===0){p.then(function(r){r.clone().json().then(function(j){last=j}).catch(function(){})}).catch(function(){})}
  return p;
};
window.addEventListener('load',function(){
  try{
    var q=new URLSearchParams(location.search);var $=function(i){return document.getElementById(i)};
    var f=q.get('from'),t=q.get('to'),re=/^\\d{4}-\\d{2}-\\d{2}$/;
    if(f&&t&&re.test(f)&&re.test(t)&&$('f-from')){$('f-from').value=f;$('f-to').value=t;$('f-from').dispatchEvent(new Event('input'));}
    var g=Number(q.get('guests')||q.get('persons')||0);if(g>0&&$('f-pers')){$('f-pers').value=g;$('f-pers').dispatchEvent(new Event('input'))}
    var b=Number(q.get('bedrooms')||0);if(b>0&&$('f-bed')&&!$('f-single').checked){$('f-bed').value=b}
    var w=q.get('work');if(w&&$('f-work'))$('f-work').value=w.slice(0,160);
    var u=q.get('unit');
    if(u&&/^[0-9a-f-]{32,40}$/i.test(u)){var bt=document.createElement('button');bt.type='button';bt.setAttribute('data-open',u);bt.hidden=true;document.body.appendChild(bt);bt.click();bt.remove()}
    else if(q.get('go')==='1'&&$('finder-form')&&w){setTimeout(function(){$('finder-form').requestSubmit()},400)}
  }catch(e){}
});
})();</script>`;
}

// ---------- Anfrage ----------
type Meta = { mode?: string; from?: string; to?: string; persons?: number; bedrooms?: number; workplace?: string; units?: Array<{ id: string; name?: string; guests?: number; price?: number }>; total?: number; currency?: string };

function sanitizeMeta(m: any): Meta | null {
  if (!m || typeof m !== "object") return null;
  const units = Array.isArray(m.units) ? m.units.slice(0, 12).filter((u: any) => u && ID.test(String(u.id))).map((u: any) => ({ id: String(u.id), name: clean(u.name, 80), guests: Math.max(1, Math.min(60, Number(u.guests) | 0 || 1)), price: Number(u.price) || undefined })) : [];
  const from = DATE.test(String(m.from)) ? String(m.from) : undefined;
  const to = DATE.test(String(m.to)) ? String(m.to) : undefined;
  return { mode: m.mode === "unit" ? "unit" : "proposal", from, to, persons: Number(m.persons) | 0 || undefined, bedrooms: Number(m.bedrooms) | 0 || undefined, workplace: clean(m.workplace, 160), units, total: Number(m.total) || undefined, currency: clean(m.currency, 3) || "EUR" };
}

async function priceCheck(inner: (r: Request) => Promise<Response>, id: string, from: string, to: string, guests: number) {
  try {
    const r = await inner(new Request("http://internal/api/preis?id=" + id + "&from=" + from + "&to=" + to + "&guests=" + guests, { headers: { "x-forwarded-for": "mail-internal" } }));
    if (!r.ok) return null;
    return await r.json() as any;
  } catch { return null; }
}

function splitName(name: string, firma: string): { first: string; last: string } {
  const p = name.split(/\s+/).filter(Boolean);
  if (p.length >= 2) return { first: p[0], last: p.slice(1).join(" ") };
  if (p.length === 1) return { first: p[0], last: firma || "-" };
  return { first: "Team", last: firma || "-" };
}

async function handleInquiry(req: Request, inner: (r: Request) => Promise<Response>): Promise<Response> {
  const lang = langOf(req);
  const ip = (req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
  const b: any = await req.json().catch(() => ({}));
  if (b.website) return J(200, { ok: true });
  const msg = (de: string, en: string) => (lang === "en" ? en : de);
  if (limited("anf:" + ip, 6, 10 * 60_000)) return J(429, { error: msg("Zu viele Anfragen. Bitte später erneut versuchen.", "Too many requests. Please try again later.") });
  const d = {
    firma: clean(b.firma, 120), name: clean(b.name, 120), email: clean(b.email, 160), telefon: clean(b.telefon, 40),
    zeitraum: clean(b.zeitraum, 160), teamgroesse: Math.max(0, Number(b.teamgroesse) | 0),
    getrennte: !!(b.getrennte_schlafzimmer && b.getrennte_schlafzimmer !== "false"),
    park: !!(b.parkplaetze && b.parkplaetze !== "false"), fahrzeuge: Math.max(0, Math.min(500, Number(b.fahrzeuge) | 0)) || null,
    nachricht: clean(b.nachricht, 2000), vorschlag: clean(b.vorschlag, 1500), kw: clean(b.kw, 40).replace(/[^a-z0-9_-]/gi, ""),
    lang, meta: sanitizeMeta(b.meta),
  };
  if (!d.firma || !d.zeitraum || d.teamgroesse < 1 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email))
    return J(400, { error: msg("Bitte Firma, E-Mail, Zeitraum und Teamgröße angeben", "Please enter company, email, period and team size") });
  const webhook = env("INQUIRY_WEBHOOK_URL");
  const mailTo = env("INQUIRY_EMAIL_TO").split(",").map((s) => s.trim()).filter(Boolean);
  const mailOn = !!(env("RESEND_API_KEY") && mailTo.length);
  if (!webhook && !mailOn) { console.error("Anfrage ohne Ziel: RESEND_API_KEY und INQUIRY_EMAIL_TO oder INQUIRY_WEBHOOK_URL setzen"); return J(503, { error: FALLBACK[lang] }); }

  // Preise und Links
  const origin = originOf(req);
  const pagePath = lang === "en" ? EN_PATH : DE_PATH;
  const m = d.meta;
  const rows: Array<{ id: string; name: string; guests: number; price: number | null; currency: string; available: boolean | null; offer: string; book: string | null }> = [];
  let offerLink = "";
  if (m && m.units && m.units.length) {
    const from = m.from, to = m.to;
    for (const u of m.units) {
      const guests = u.guests || 1;
      const pr = from && to ? await priceCheck(inner, u.id, from, to, guests) : null;
      const q = new URLSearchParams(); if (from && to) { q.set("from", from); q.set("to", to); } q.set("guests", String(guests)); q.set("unit", u.id); if (d.kw) q.set("kw", d.kw);
      const offer = origin + pagePath + "?" + q.toString();
      let book: string | null = null;
      if (secret() && from && to && pr && pr.available === true) {
        const nm = splitName(d.name, d.firma);
        book = origin + "/buchen?t=" + sign({ u: u.id, un: u.name, f: from, t: to, g: guests, fn: nm.first, ln: nm.last, e: d.email, ph: d.telefon, c: d.firma, p: pr.total, exp: Date.now() + 7 * 24 * 3600_000, n: randomBytes(6).toString("hex") });
      }
      rows.push({ id: u.id, name: u.name || u.id, guests, price: pr && pr.available === true ? pr.total : (u.price ?? null), currency: (pr && pr.currency) || m.currency || "EUR", available: pr ? pr.available : null, offer, book });
    }
    if (m.mode === "proposal" && m.from && m.to) {
      const q = new URLSearchParams({ from: m.from, to: m.to, persons: String(m.persons || d.teamgroesse), go: "1" });
      if (m.bedrooms) q.set("bedrooms", String(m.bedrooms)); if (m.workplace) q.set("work", m.workplace.split(",")[0]); if (d.kw) q.set("kw", d.kw);
      offerLink = origin + pagePath + "?" + q.toString();
    }
  }
  const total = rows.length && rows.every((r) => r.price != null) ? rows.reduce((s, r) => s + (r.price || 0), 0) : (m?.total ?? null);
  const cur = rows[0]?.currency || m?.currency || "EUR";

  const L: string[] = [
    "Neue Teamanfrage über die Firmenseite" + (lang === "en" ? " (Seite: Englisch)" : ""), "",
    "Firma: " + d.firma, "Ansprechperson: " + (d.name || "-"), "E-Mail: " + d.email, "Telefon: " + (d.telefon || "-"),
    "Zeitraum: " + d.zeitraum, "Teamgröße: " + d.teamgroesse, "Getrennte Schlafzimmer: " + (d.getrennte ? "ja" : "nein"),
    "Parkplätze: " + (d.park ? "ja" : "nein"), "Anzahl Fahrzeuge: " + (d.fahrzeuge || "-"), ...(d.kw ? ["Kampagne: " + d.kw] : []), "",
    "Gewählter Vorschlag: " + (d.vorschlag || "-"),
  ];
  if (m?.workplace) L.push("Arbeitsort: " + m.workplace);
  if (m?.from && m?.to) L.push("Zeitraum laut Finder: " + dde(m.from) + " bis " + dde(m.to));
  if (rows.length) {
    L.push("", "Unterkünfte mit aktuellen Elev8-Preisen:");
    for (const r of rows) {
      L.push("- " + r.name + " (" + r.guests + " Pers.): " + (r.available === false ? "im Zeitraum NICHT frei" : r.price != null ? money(r.price, r.currency) : "Preis nicht ermittelt"));
      L.push("  Angebot ansehen: " + r.offer);
      if (r.book) L.push("  In Elev8 als Anfrage anlegen: " + r.book);
    }
    if (total != null) L.push("Total: " + money(total, cur));
    if (offerLink) L.push("", "Vorschlag im Finder öffnen: " + offerLink);
  }
  L.push("", "Nachricht: " + (d.nachricht || "-"), "", "Antworten Sie direkt auf diese Mail: Die Antwort geht an " + d.email + ".");

  const rowHtml = rows.map((r) => "<tr><td style='padding:6px 10px;border-bottom:1px solid #e7e2da'><b>" + esc(r.name) + "</b><br><span style='color:#6b645b'>" + r.guests + " Pers.</span></td><td style='padding:6px 10px;border-bottom:1px solid #e7e2da;text-align:right;white-space:nowrap'>" + (r.available === false ? "<span style='color:#b42318'>nicht frei</span>" : r.price != null ? esc(money(r.price, r.currency)) : "–") + "</td><td style='padding:6px 10px;border-bottom:1px solid #e7e2da;white-space:nowrap'><a href='" + esc(r.offer) + "'>Angebot</a>" + (r.book ? " · <a href='" + esc(r.book) + "'>In Elev8 anlegen</a>" : "") + "</td></tr>").join("");
  const html = "<div style=\"font-family:Inter,Arial,sans-serif;font-size:15px;color:#2b2623;max-width:640px\">"
    + "<h2 style='margin:0 0 12px'>Neue Teamanfrage" + (lang === "en" ? " (EN)" : "") + "</h2>"
    + "<p style='margin:0 0 12px'><b>" + esc(d.firma) + "</b><br>" + esc(d.name || "-") + " · <a href='mailto:" + esc(d.email) + "'>" + esc(d.email) + "</a>" + (d.telefon ? " · " + esc(d.telefon) : "") + "</p>"
    + "<p style='margin:0 0 12px'>Zeitraum: " + esc(d.zeitraum) + "<br>Teamgröße: " + d.teamgroesse + " · Getrennte Schlafzimmer: " + (d.getrennte ? "ja" : "nein") + " · Parkplätze: " + (d.park ? "ja" + (d.fahrzeuge ? " (" + d.fahrzeuge + " Fahrzeuge)" : "") : "nein") + (d.kw ? "<br>Kampagne: " + esc(d.kw) : "") + "</p>"
    + (d.vorschlag ? "<p style='margin:0 0 12px'><b>Gewählt:</b> " + esc(d.vorschlag) + "</p>" : "")
    + (rows.length ? "<table style='border-collapse:collapse;width:100%;margin:0 0 8px'>" + rowHtml + "</table>" + (total != null ? "<p style='margin:0 0 12px'><b>Total: " + esc(money(total, cur)) + "</b></p>" : "") + (offerLink ? "<p style='margin:0 0 12px'><a href='" + esc(offerLink) + "'>Vorschlag im Finder öffnen</a></p>" : "") : "")
    + (d.nachricht ? "<p style='margin:0 0 12px'><b>Nachricht:</b><br>" + esc(d.nachricht).replace(/\n/g, "<br>") + "</p>" : "")
    + "<p style='color:#6b645b;font-size:13px'>Antworten Sie direkt auf diese Mail: Die Antwort geht an " + esc(d.email) + ".</p></div>";

  let okAny = false;
  if (webhook) {
    try {
      const r = await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quelle: "firmenunterkuenfte-wolfsburg", eingang: new Date().toISOString(), sprache: lang, kampagne: d.kw || null, firma: d.firma, name: d.name, email: d.email, telefon: d.telefon, zeitraum: d.zeitraum, teamgroesse: d.teamgroesse, getrennte_schlafzimmer: d.getrennte, parkplaetze: d.park, fahrzeuge: d.fahrzeuge, nachricht: d.nachricht, vorschlag: d.vorschlag, arbeitsort: m?.workplace || null, einzug: m?.from || null, auszug: m?.to || null, unterkuenfte: rows.map((r) => ({ id: r.id, name: r.name, personen: r.guests, preis: r.price, waehrung: r.currency, frei: r.available, angebot_link: r.offer, elev8_link: r.book })), total }) });
      if (r.ok) okAny = true; else console.error("Webhook:", r.status);
    } catch (e: any) { console.error("Webhook:", String(e?.message || e).slice(0, 200)); }
  }
  if (mailOn) {
    try {
      const from = env("INQUIRY_EMAIL_FROM") || "Green Man Anfragen <onboarding@resend.dev>";
      const tags = [{ name: "source", value: "firmenseite" }, { name: "lang", value: lang }, ...(d.kw ? [{ name: "kw", value: d.kw }] : [])];
      const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env("RESEND_API_KEY"), "Content-Type": "application/json" }, body: JSON.stringify({ from, to: mailTo, reply_to: d.email, subject: "Neue Teamanfrage: " + d.firma + " (" + d.teamgroesse + " Personen)" + (lang === "en" ? " [EN]" : ""), text: L.join("\n"), html, tags }) });
      if (r.ok) okAny = true; else console.error("Resend:", r.status, (await r.text()).slice(0, 200));
    } catch (e: any) { console.error("Mail:", String(e?.message || e).slice(0, 200)); }
  }
  if (!okAny) return J(502, { error: FALLBACK[lang] });
  return J(200, { ok: true });
}

// ---------- Buchungslink (für das Team von Green Man) ----------
const PAGE_CSS = "body{font-family:Inter,Arial,sans-serif;background:#faf8f4;color:#2b2623;margin:0;padding:24px}main{max-width:560px;margin:8vh auto;background:#fff;border:1px solid #e7e2da;border-radius:20px;padding:28px}h1{font-size:1.4rem;margin:0 0 12px;font-weight:500}dl{margin:16px 0;display:grid;grid-template-columns:auto 1fr;gap:6px 16px}dt{color:#6b645b}dd{margin:0}button,a.b{display:inline-block;background:#9ABB50;color:#fff;border:0;border-radius:999px;padding:12px 22px;font:inherit;font-weight:500;cursor:pointer;text-decoration:none}.m{color:#6b645b;font-size:.9rem}.e{color:#b42318}code{word-break:break-all}";
const shell = (inner: string) => "<!doctype html><html lang=de><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><meta name=robots content=noindex><title>Green Man Buchung</title><style>" + PAGE_CSS + "</style></head><body><main>" + inner + "</main></body></html>";

function bookingDetails(p: any): string {
  return "<dl><dt>Unterkunft</dt><dd>" + esc(p.un || p.u) + "</dd><dt>Zeitraum</dt><dd>" + dde(p.f) + " bis " + dde(p.t) + "</dd><dt>Personen</dt><dd>" + esc(p.g) + "</dd><dt>Gast</dt><dd>" + esc(p.fn + " " + p.ln) + "<br>" + esc(p.e) + (p.ph ? "<br>" + esc(p.ph) : "") + "</dd><dt>Firma</dt><dd>" + esc(p.c) + "</dd>" + (p.p ? "<dt>Preis</dt><dd>" + esc(money(p.p)) + " (bei Erstellung der Mail)</dd>" : "") + "</dl>";
}

async function handleBooking(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const p = verify(url.searchParams.get("t") || "");
    if (!p) return HTMLR(shell("<h1>Link ungültig oder abgelaufen</h1><p class=m>Dieser Buchungslink ist nicht mehr gültig (Gültigkeit 7 Tage). Bitte die Anfrage direkt in Elev8 anlegen.</p>"), 400);
    return HTMLR(shell("<h1>Anfrage in Elev8 anlegen</h1><p class=m>Mit dem Klick wird in Elev8 eine Reservierung im Status Anfrage angelegt. Der Gast erhält dadurch noch keine Nachricht.</p>" + bookingDetails(p) + "<form method=post action=/buchen><input type=hidden name=t value=\"" + esc(url.searchParams.get("t")) + "\"><button type=submit>Jetzt anlegen</button></form>"));
  }
  if (req.method !== "POST") return HTMLR(shell("<h1>Nicht erlaubt</h1>"), 405);
  const ip = (req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
  if (limited("buch:" + ip, 10, 10 * 60_000)) return HTMLR(shell("<h1>Zu viele Versuche</h1><p class=m>Bitte später erneut versuchen.</p>"), 429);
  const f = await req.formData().catch(() => null);
  const token = f ? String(f.get("t") || "") : "";
  const p = verify(token);
  if (!p) return HTMLR(shell("<h1>Link ungültig oder abgelaufen</h1>"), 400);
  const args: Record<string, unknown> = {
    listing_id: p.u, check_in_date: p.f, check_out_date: p.t, number_of_adults: p.g, first_name: p.fn, last_name: p.ln, email: p.e,
    special_requests: "Firmenanfrage über die Firmenseite: " + p.c,
    idempotency_key: "gm-" + createHash("sha256").update(token).digest("hex").slice(0, 40),
  };
  if (/^\+\d{8,15}$/.test(String(p.ph || "").replace(/[\s()\-]/g, ""))) args.phone = String(p.ph).replace(/[\s()\-]/g, "");
  try {
    const r = await mcpCall("create_reservation_inquiry", args);
    const pay = typeof r === "object" && r ? (r.payment_url || r.paymentUrl || r.payment_link || null) : null;
    const resId = typeof r === "object" && r ? (r.reservation_id || r.id || r.reservation?.id || "") : "";
    return HTMLR(shell("<h1>Anfrage ist in Elev8 angelegt</h1>" + bookingDetails(p) + (resId ? "<p class=m>Reservierung: <code>" + esc(resId) + "</code></p>" : "") + (pay ? "<p>Zahlungslink für den Gast (ca. 30 Minuten gültig):</p><p><a class=b href=\"" + esc(pay) + "\">Zahlungslink öffnen</a></p><p class=m><code>" + esc(pay) + "</code></p>" : "<p class=m>Es wurde kein Zahlungslink zurückgegeben. Bitte in Elev8 prüfen.</p>")));
  } catch (e: any) {
    console.error("Buchung:", String(e?.message || e).slice(0, 300));
    return HTMLR(shell("<h1 class=e>Das hat nicht geklappt</h1><p class=m>Elev8 hat die Anfrage nicht angelegt: " + esc(String(e?.message || "unbekannter Fehler").slice(0, 300)) + "</p><p class=m>Bitte die Anfrage direkt in Elev8 anlegen.</p>"), 502);
  }
}

// ---------- Server-Schicht ----------
const origServe = Bun.serve.bind(Bun) as any;
(Bun as any).serve = (opts: any) => {
  const innerFetch = opts.fetch as (req: Request, server: any) => Promise<Response>;
  const inner = (r: Request) => innerFetch(r, undefined as any);
  return origServe({
    ...opts,
    async fetch(req: Request, server: any) {
      try {
        const url = new URL(req.url);
        const path = url.pathname;
        if (req.method === "GET" && path === "/") return Response.redirect(DE_PATH, 302);
        if (req.method === "GET" && (path === LEGACY || path === LEGACY.slice(0, -1))) return Response.redirect(DE_PATH + url.search, 301);
        const pageLang: Lang | null = [DE_PATH, DE_PATH.slice(0, -1)].includes(path) ? "de" : [EN_PATH, EN_PATH.slice(0, -1)].includes(path) ? "en" : null;
        if (req.method === "GET" && pageLang) {
          const r = await innerFetch(new Request(url.origin + LEGACY + url.search, { headers: req.headers }), server);
          const ct = r.headers.get("content-type") || "";
          if (r.status !== 200 || !ct.startsWith("text/html")) return r;
          let html = await r.text();
          if (pageLang === "en") html = translatePage(html);
          html = localizeHead(html, pageLang).replace("</body>", clientScript(pageLang) + "</body>");
          const h = new Headers(r.headers); h.delete("content-length"); h.set("Content-Language", pageLang);
          return new Response(html, { status: 200, headers: h });
        }
        if (path === "/buchen") return await handleBooking(req);
        if (req.method === "POST" && path === "/api/anfrage") return await handleInquiry(req, inner);
        if (path.startsWith("/api/") && req.method !== "OPTIONS") {
          const r = await innerFetch(req, server);
          if (langOf(req) !== "en" || !(r.headers.get("content-type") || "").includes("json")) return r;
          const txt = await r.text();
          let j: any; try { j = JSON.parse(txt); } catch { return new Response(txt, { status: r.status, headers: r.headers }); }
          j = path === "/api/unit" ? translateJson(translateUnit(j)) : translateJson(j);
          const h = new Headers(r.headers); h.delete("content-length");
          return new Response(JSON.stringify(j), { status: r.status, headers: h });
        }
      } catch (e: any) {
        console.error("start.ts:", String(e?.message || e).slice(0, 300));
        return J(500, { error: "Interner Fehler" });
      }
      return innerFetch(req, server);
    },
  });
};

await import("./main.ts");
