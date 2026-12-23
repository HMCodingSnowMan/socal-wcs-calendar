/*
 * GET /api/events?start=YYYY-MM-DD&end=YYYY-MM-DD
 *
 * Vercel serverless function. Reads the public SoCal WCS Google Calendar with
 * the Calendar API v3 and returns a trimmed, parsed list of events. The API key
 * lives in process.env.socalwcscalendar (GOOGLE_API_KEY also works) and never
 * reaches the browser.
 *
 * `start` and `end` are inclusive calendar dates in Los Angeles time.
 *
 * Response: { events: [ { id, title, city, venue, location, start, end,
 *   allDay, note, classes, social, teaching, dj, info, tags } ] }
 *
 * Timed events: start/end are ISO strings in LA time, e.g.
 *   "2026-12-08T19:00:00-08:00".
 * All-day events: start/end are dates ("2026-12-12"), and end is EXCLUSIVE
 *   (the day after the last day), matching Google Calendar.
 *
 * No npm dependencies. Uses the global fetch in Node 18+.
 */
"use strict";

const CALENDAR_ID =
  "9132e0850ab892ff06a655c08f1d0099baaf05ec1ed99163a699ecba077c1bea@group.calendar.google.com";
const TIME_ZONE = "America/Los_Angeles";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 100;
const MAX_PAGES = 10;

// Description labels we understand. `null` means "parse but never send".
const LABELS = {
  classes: "classes",
  class: "classes",
  workshop: "classes",
  social: "social",
  teaching: "teaching",
  hosting: "teaching",
  dj: "dj",
  info: "info",
  tags: "tags",
  source: null,
  locked: null,
};

// "Label: value". The (?!\/\/) keeps bare URLs like "https://..." from
// looking like a label.
const LABELED_LINE = /^([A-Za-z][A-Za-z ]{0,24}):(?!\/\/)\s*(.*)$/;

// ---- Dates and time zones ---------------------------------------------------

const offsetFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  timeZoneName: "longOffset",
});

// LA's UTC offset at an instant, as "-08:00" or "-07:00".
function lookUpOffset(ms) {
  const part = offsetFormat.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName");
  const m = /GMT([+-]\d{2})(?::?(\d{2}))?/.exec(part ? part.value : "");
  return m ? `${m[1]}:${m[2] || "00"}` : "-08:00";
}

// Time zone lookups are slow, and the feed needs thousands. So each month is
// looked up once: its offset at the start and end and, if the clocks change
// in between, the exact minute they do.
const monthOffsets = new Map();

function zoneOffset(date) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const key = year * 12 + month;
  let entry = monthOffsets.get(key);
  if (!entry) {
    let low = Date.UTC(year, month, 1);
    let high = Date.UTC(year, month + 1, 1);
    entry = { before: lookUpOffset(low), after: lookUpOffset(high), change: high };
    if (entry.before !== entry.after) {
      while (high - low > 60000) {
        const mid = Math.floor((low + high) / 120000) * 60000;
        if (lookUpOffset(mid) === entry.before) low = mid;
        else high = mid;
      }
      entry.change = high;
    }
    monthOffsets.set(key, entry);
  }
  return date.getTime() < entry.change ? entry.before : entry.after;
}

// Midnight in LA on a date, as RFC 3339. 08:00 UTC is midnight or 1 AM in LA,
// always before the 2 AM DST switch, so it has the same offset as midnight.
function laMidnight(ymd) {
  return `${ymd}T00:00:00${zoneOffset(new Date(`${ymd}T08:00:00Z`))}`;
}

function addDays(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isRealDate(ymd) {
  if (!DATE_RE.test(ymd)) return false;
  const d = new Date(`${ymd}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === ymd;
}

// Any RFC 3339 instant -> LA wall time with offset.
function toLaIso(value) {
  const date = new Date(value);
  if (isNaN(date)) return value;
  const offset = zoneOffset(date);
  const minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6));
  const shift = (offset[0] === "-" ? -minutes : minutes) * 60000;
  return new Date(date.getTime() + shift).toISOString().slice(0, 19) + offset;
}

// ---- Description parsing ----------------------------------------------------

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/gi, "&");
}

// Google Calendar descriptions are often HTML. Turn them into plain lines.
function descriptionLines(description) {
  const text = decodeEntities(
    String(description || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
      // Keep a link's URL when its text is the URL (or empty).
      .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
        const label = inner.replace(/<[^>]+>/g, "").trim();
        return !label || /^(https?:\/\/|www\.)/i.test(label) ? href : label;
      })
      .replace(/<[^>]+>/g, "")
  );
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// First http(s) URL in a value. Bare domains get https://. Anything else
// (javascript:, mailto:, ...) is dropped.
function safeUrl(value) {
  const match = /(https?:\/\/\S+|www\.\S+|[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*)/i.exec(value || "");
  if (!match) return null;
  let url = match[1].replace(/[),.]+$/, "");
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch (e) {
    return null;
  }
}

function parseDescription(description) {
  const out = { note: null, classes: null, social: null, teaching: null, dj: null, info: null, tags: [] };
  const lines = descriptionLines(description);

  lines.forEach((line, index) => {
    const m = LABELED_LINE.exec(line);
    if (!m) {
      if (index === 0) out.note = line;
      return;
    }

    const label = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (!Object.prototype.hasOwnProperty.call(LABELS, label)) return;
    const field = LABELS[label];
    if (!field || !value) return; // Source:, Locked:, or empty

    if (field === "tags") {
      value
        .split(/[,;]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .forEach((t) => {
          if (out.tags.indexOf(t) === -1) out.tags.push(t);
        });
    } else if (field === "info") {
      out.info = out.info || safeUrl(value);
    } else {
      out[field] = out[field] ? `${out[field]}; ${value}` : value;
    }
  });

  return out;
}

// ---- US or international conventions ----------------------------------------

// Country names as they end a location ("Paris, France"), lowercase.
const FOREIGN_COUNTRIES = (() => {
  const names = new Set([
    "uk", "england", "scotland", "wales", "northern ireland", "great britain",
    "czech republic", "czechia", "holland", "the netherlands", "korea",
    "south korea", "turkey", "uae", "hong kong", "macau",
  ]);
  const display = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const name = display.of(String.fromCharCode(a, b));
      if (name) names.add(name.toLowerCase());
    }
  }
  // The US and its territories, and Georgia (far more likely the state).
  ["united states", "puerto rico", "guam", "u.s. virgin islands", "georgia"].forEach((n) => names.delete(n));
  return names;
})();

// Adds a "US Convention" or "International Convention" tag to conventions,
// based on the country that ends the location. No country means US, since
// local events often leave it out. Either tag set by hand wins.
function tagConvention(ev) {
  const has = (re) => ev.tags.some((t) => re.test(t));
  if (!has(/^conventions?$/i) || has(/^(us|international) conventions?$/i)) return ev;
  const country = String(ev.location || ev.city || "").split(",").pop().trim().toLowerCase();
  ev.tags.push(FOREIGN_COUNTRIES.has(country) ? "International Convention" : "US Convention");
  return ev;
}

// ---- Event shaping ----------------------------------------------------------

function parseEvent(item) {
  const summary = String(item.summary || "").trim();
  const split = summary.indexOf(" | ");
  const title = split === -1 ? summary : summary.slice(0, split).trim();
  const city = split === -1 ? null : summary.slice(split + 3).trim() || null;

  const location = String(item.location || "").trim() || null;
  const venue = location ? location.split(",")[0].trim() || null : null;

  const allDay = Boolean(item.start && item.start.date);
  const start = allDay ? item.start.date : toLaIso(item.start && item.start.dateTime);
  const end = allDay
    ? (item.end && item.end.date) || addDays(item.start.date, 1)
    : toLaIso((item.end && item.end.dateTime) || item.start.dateTime);

  return tagConvention(
    Object.assign(
      { id: item.id, title: title || "Untitled", city, venue, location, start, end, allDay },
      parseDescription(item.description)
    )
  );
}

async function fetchEvents(apiKey, start, end) {
  const items = [];
  let pageToken = "";

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      key: apiKey,
      timeMin: laMidnight(start),
      timeMax: laMidnight(addDays(end, 1)),
      singleEvents: "true",
      orderBy: "startTime",
      timeZone: TIME_ZONE,
      maxResults: "2500",
      fields:
        "nextPageToken,items(id,status,summary,location,description,start,end)",
    });
    if (pageToken) params.set("pageToken", pageToken);

    const url =
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}` +
      `/events?${params}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      throw new Error(`Google Calendar responded ${response.status}`);
    }

    const data = await response.json();
    (data.items || []).forEach((item) => {
      if (item && item.status !== "cancelled" && item.start) items.push(item);
    });
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }

  return items.map(parseEvent);
}

// ---- Handler ----------------------------------------------------------------

function send(res, status, body, cacheControl) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", cacheControl);
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  const start = query.get("start") || "";
  const end = query.get("end") || "";

  if (!isRealDate(start) || !isRealDate(end) || end < start) {
    return send(res, 400, { error: "Use ?start=YYYY-MM-DD&end=YYYY-MM-DD." }, "no-store");
  }
  if (addDays(start, MAX_RANGE_DAYS) < end) {
    return send(res, 400, { error: `Date range is limited to ${MAX_RANGE_DAYS} days.` }, "no-store");
  }

  const apiKey = process.env.socalwcscalendar || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.error("socalwcscalendar (Google API key) is not set");
    return send(res, 502, { error: "The calendar isn't configured yet." }, "no-store");
  }

  try {
    const events = await fetchEvents(apiKey, start, end);
    return send(res, 200, { events }, "s-maxage=300, stale-while-revalidate=600");
  } catch (err) {
    // Log the message only. The request URL contains the API key.
    console.error("Calendar fetch failed:", err && err.message);
    return send(res, 502, { error: "Couldn't load events from Google Calendar." }, "no-store");
  }
};

// Exposed for local tests and the subscription feed.
module.exports.parseEvent = parseEvent;
module.exports.laMidnight = laMidnight;
// Shared with api/feed.js.
module.exports.fetchEvents = fetchEvents;
module.exports.addDays = addDays;
