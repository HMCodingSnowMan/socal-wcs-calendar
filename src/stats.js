/*
 * Tap counter and the private stats page.
 *
 *   POST /api/tap  { kind, item }  adds one to today's tally
 *   GET  /stats                    totals, behind a password
 *
 * Only tallies are kept: a day, what was tapped, and how many times.
 * Nothing about who tapped it. The password is the Cloudflare secret
 * "statspassword"; without it the page stays closed.
 */
import { DurableObject } from "cloudflare:workers";
import eventsApi from "../api/events.js";

const { fetchEvents, addDays } = eventsApi;
const EVENT_KINDS = ["open", "directions", "info", "save", "share"];
const SUBSCRIBE_ITEMS = ["google", "apple"];
const MAX_NEW_ITEMS_PER_DAY = 1500; // keeps junk requests from filling storage

const RANGES = [
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "all", label: "All time" },
];

export class TapCounter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS taps (day TEXT, kind TEXT, item TEXT, n INTEGER, PRIMARY KEY (day, kind, item)) WITHOUT ROWID"
    );
  }

  add(day, kind, item) {
    const sql = this.ctx.storage.sql;
    const known = sql.exec("SELECT 1 FROM taps WHERE day = ? AND kind = ? AND item = ?", day, kind, item).toArray();
    if (!known.length) {
      const { c } = sql.exec("SELECT COUNT(*) AS c FROM taps WHERE day = ?", day).one();
      if (c >= MAX_NEW_ITEMS_PER_DAY) return;
    }
    sql.exec(
      "INSERT INTO taps VALUES (?, ?, ?, 1) ON CONFLICT (day, kind, item) DO UPDATE SET n = n + 1",
      day, kind, item
    );
  }

  // Adds one unless today's tally has reached the limit.
  underLimit(day, kind, item, limit) {
    const row = this.ctx.storage.sql
      .exec("SELECT n FROM taps WHERE day = ? AND kind = ? AND item = ?", day, kind, item).toArray()[0];
    if (row && row.n >= limit) return false;
    this.add(day, kind, item);
    return true;
  }

  totals(since) {
    const sql = this.ctx.storage.sql;
    return {
      first: sql.exec("SELECT MIN(day) AS d FROM taps").one().d,
      rows: sql.exec("SELECT kind, item, SUM(n) AS n FROM taps WHERE day >= ? GROUP BY kind, item", since).toArray(),
    };
  }
}

export const counter = (env) => env.TAPS.get(env.TAPS.idFromName("site"));

export function todayLa() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

// Each night of a weekly series has its own id ("abc_20270104T030000Z").
// Count the series as one.
const seriesId = (id) => String(id).replace(/_\d{8}(T\d{6}Z)?$/, "");

export async function handleTap(request, env) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    return new Response("Forbidden", { status: 403 });
  }
  let tap = null;
  try {
    const text = await request.text();
    if (text.length <= 400) tap = JSON.parse(text);
  } catch { /* not JSON */ }

  const kind = tap && tap.kind;
  let item = tap && tap.item;
  if (kind === "subscribe") {
    if (!SUBSCRIBE_ITEMS.includes(item)) item = null;
  } else if (EVENT_KINDS.includes(kind)) {
    item = /^[\w-]{5,200}$/.test(item) ? seriesId(item) : null;
  } else {
    item = null;
  }
  if (!item) return new Response("Bad request", { status: 400 });

  await counter(env).add(todayLa(), kind, item);
  return new Response(null, { status: 204 });
}

// ---- Stats page -------------------------------------------------------------

async function samePassword(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(a, b);
}

function givenPassword(request) {
  const m = /^Basic (.+)$/i.exec(request.headers.get("Authorization") || "");
  if (!m) return null;
  try {
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const pair = new TextDecoder().decode(bytes);
    return pair.slice(pair.indexOf(":") + 1); // any username works
  } catch {
    return null;
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Adds up taps per event. Series that share a name and city are one line.
function sumEvents(rows, events) {
  const names = new Map();
  events.forEach((ev) => names.set(seriesId(ev.id), ev.title + (ev.city ? ` | ${ev.city}` : "")));
  const lines = new Map();
  rows.forEach(({ kind, item, n }) => {
    if (!EVENT_KINDS.includes(kind)) return;
    const name = names.get(item) || "Not on the calendar anymore";
    if (!lines.has(name)) lines.set(name, { name, open: 0, directions: 0, info: 0, save: 0, share: 0 });
    lines.get(name)[kind] += n;
  });
  const all = (l) => EVENT_KINDS.reduce((sum, k) => sum + l[k], 0);
  return [...lines.values()].sort((a, b) => b.open - a.open || all(b) - all(a) || a.name.localeCompare(b.name));
}

function page(body, status = 200, headers = {}) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Calendar stats</title><style>
:root{color-scheme:light dark;--bg:#faf7f2;--card:#fff;--text:#1f1b24;--dim:#655d6e;--line:#e6dfd5;--accent:#c2410c}
@media (prefers-color-scheme:dark){:root{--bg:#17141a;--card:#221d27;--text:#f3eff6;--dim:#b3a9bd;--line:#3a3341;--accent:#fb923c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}h1{font-size:24px;margin:0}h2{font-size:18px;margin:32px 0 8px}
.dim{color:var(--dim);font-size:14px;margin:4px 0}nav{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0}
nav a{padding:9px 14px;border:1px solid var(--line);border-radius:999px;color:var(--text);text-decoration:none}
nav a[aria-current]{border-color:var(--accent);color:var(--accent);font-weight:600}
.nums{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}
.num{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}.num b{display:block;font-size:28px;line-height:1.2}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:10px 12px;text-align:right;border-top:1px solid var(--line)}
thead th{border-top:0;font-size:14px;color:var(--dim)}th:first-child{text-align:left;min-width:170px}tbody th{font-weight:500}
</style></head><body><main>${body}</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...headers } }
  );
}

export async function handleStats(request, env) {
  if (!env.statspassword) {
    return page("<h1>Stats aren't set up yet</h1><p>Add a secret named <b>statspassword</b> to this Worker in Cloudflare. Taps are already being counted.</p>", 503);
  }
  const given = givenPassword(request);
  if (given === null || !(await samePassword(given, env.statspassword))) {
    return page("<h1>Password needed</h1><p>Reload the page to try again.</p>", 401, {
      "WWW-Authenticate": 'Basic realm="Calendar stats", charset="UTF-8"',
    });
  }

  const picked = new URL(request.url).searchParams.get("range");
  const range = RANGES.find((r) => r.id === picked) || RANGES[1];
  const today = todayLa();
  const since = range.days ? addDays(today, 1 - range.days) : "0000-00-00";
  const { first, rows } = await counter(env).totals(since);

  let events = [];
  let namesFailed = false;
  if (rows.some((r) => EVENT_KINDS.includes(r.kind))) {
    try {
      const from = first > since ? first : since;
      events = await fetchEvents(process.env.socalwcscalendar, addDays(from, -31), addDays(today, 400));
    } catch (err) {
      console.error("Stats: event names failed:", err && err.message);
      namesFailed = true;
    }
  }

  const sum = (kind, item) => rows.reduce((t, r) => t + (r.kind === kind && (!item || r.item === item) ? r.n : 0), 0);
  const num = (label, n) => `<div class="num"><b>${n.toLocaleString("en-US")}</b>${label}</div>`;
  const lines = sumEvents(rows, events);
  const tabs = RANGES.map((r) => `<a href="/stats?range=${r.id}"${r === range ? ' aria-current="page"' : ""}>${r.label}</a>`).join("");

  let table = '<p class="dim">No event taps in these dates.</p>';
  if (namesFailed) {
    table = "<p>Couldn't load event names from Google Calendar. Reload to try again.</p>";
  } else if (lines.length) {
    const body = lines.map((l) =>
      `<tr><th scope="row">${esc(l.name)}</th>${EVENT_KINDS.map((k) => `<td>${l[k]}</td>`).join("")}</tr>`).join("");
    table = `<div class="scroll"><table><thead><tr><th>Event</th><th>Opens</th><th>Directions</th><th>Info</th><th>Saved</th><th>Shared</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }

  return page(`<h1>Calendar stats</h1>
<p class="dim">${first ? `Counting since ${esc(first)}.` : "Nothing counted yet."} Taps, not people. Visits are in Cloudflare Web Analytics.</p>
<nav aria-label="Dates">${tabs}</nav>
<div class="nums">${num("Google subscribe taps", sum("subscribe", "google"))}${num("Apple subscribe taps", sum("subscribe", "apple"))}${num("Event opens", sum("open"))}</div>
<h2>Events</h2>
${table}
<p class="dim">Each button counts once per page load. A weekly series is one line.</p>`);
}
