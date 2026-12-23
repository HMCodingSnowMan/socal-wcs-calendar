/*
 * GET /api/feed?areas=la,oc
 *
 * A calendar feed (iCalendar / .ics) that people subscribe to from Google,
 * Apple or Outlook. It holds only the events that match the area chips they
 * had picked on the site, using the same rules as the page:
 *
 *   - "all", or areas left out: every area, without Online events
 *   - otherwise: events tagged with any of the picked areas
 *   - conventions only when picked (usconvention, internationalconvention),
 *     even if they're also tagged with an area
 *
 * So "all,usconvention" is every dance plus US conventions, while
 * "usconvention" alone (from older subscriptions) is only those conventions.
 *
 * Covers the last 30 days and the next 365. Calendar apps re-download it on
 * their own schedule (Google every several hours to a day, Apple per its
 * refresh setting), so edits reach subscribers more slowly than on the site.
 */
"use strict";

const { fetchEvents, addDays } = require("./events");

// On Cloudflare, src/worker.js sets SITE_URL to the address being used.
const siteUrl = () => process.env.SITE_URL || "https://socal-wcs-calendar.vercel.app";
const TIME_ZONE = "America/Los_Angeles";
const DAYS_BACK = 30;
const DAYS_AHEAD = 365;

// Same ids and labels as the area chips in script.js.
const AREAS = {
  all: "All",
  la: "LA",
  valley: "Valley",
  oc: "OC",
  sd: "SD",
  oceanside: "Oceanside",
  usconvention: "US Conventions",
  internationalconvention: "International Conventions",
  // Both kinds. No longer a chip, but older subscriptions still use it.
  convention: "Conventions",
  online: "Online",
};

const CONVENTIONS = ["usconvention", "internationalconvention", "convention"];

// Same as normTag in script.js: "Conventions" -> "convention".
function normTag(tag) {
  const t = String(tag).toLowerCase().replace(/[^a-z0-9]/g, "");
  return t.length > 3 && /s$/.test(t) ? t.slice(0, -1) : t;
}

function readAreas(value) {
  const picked = [];
  String(value || "")
    .toLowerCase()
    .split(/[,\s]+/)
    .forEach((id) => {
      if (Object.prototype.hasOwnProperty.call(AREAS, id) && picked.indexOf(id) === -1) picked.push(id);
    });
  // Keep a fixed order so the same choice always gives the same name.
  return Object.keys(AREAS).filter((id) => picked.indexOf(id) !== -1);
}

function matches(ev, areas) {
  const tags = (ev.tags || []).map(normTag);
  if (tags.some((t) => CONVENTIONS.indexOf(t) !== -1)) {
    return areas.some((id) => CONVENTIONS.indexOf(id) !== -1 && tags.indexOf(id) !== -1);
  }
  if (!areas.length || areas.indexOf("all") !== -1) return tags.indexOf("online") === -1;
  return areas.some((id) => tags.indexOf(id) !== -1);
}

function todayLa() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

// ---- iCalendar writing -------------------------------------------------------

function escapeText(text) {
  return String(text)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

// Lines longer than 75 bytes are folded: CRLF plus a space. Never split a
// multi-byte character.
function fold(line) {
  if (Buffer.byteLength(line) <= 75) return line;
  const out = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const code = ch.codePointAt(0);
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

function utcStamp(value) {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function dateValue(ymd) {
  return ymd.replace(/-/g, "");
}

function eventLines(ev, stamp) {
  const firstDay = ev.allDay ? ev.start : ev.start.slice(0, 10);
  const details = [
    ev.note,
    ev.classes && `Classes: ${ev.classes}`,
    ev.social && `Social: ${ev.social}`,
    ev.teaching && `Teaching: ${ev.teaching}`,
    ev.dj && `DJ: ${ev.dj}`,
    ev.info && `Info: ${ev.info}`,
  ].filter(Boolean);
  const link = `${siteUrl()}/#event=${encodeURIComponent(ev.id)}&day=${firstDay}`;
  details.push(`More on the SoCal WCS Calendar: ${link}`);

  const lines = [
    "BEGIN:VEVENT",
    `UID:${ev.id}@socal-wcs-calendar`,
    `DTSTAMP:${stamp}`,
  ];
  if (ev.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${dateValue(ev.start)}`);
    lines.push(`DTEND;VALUE=DATE:${dateValue(ev.end)}`);
  } else {
    lines.push(`DTSTART:${utcStamp(ev.start)}`);
    lines.push(`DTEND:${utcStamp(ev.end)}`);
  }
  lines.push(`SUMMARY:${escapeText(ev.title + (ev.city ? ` | ${ev.city}` : ""))}`);
  if (ev.location) lines.push(`LOCATION:${escapeText(ev.location)}`);
  lines.push(`DESCRIPTION:${escapeText(details.join("\n"))}`);
  lines.push(`URL:${link}`);
  lines.push("END:VEVENT");
  return lines;
}

function buildCalendar(events, areas) {
  const name = areas.length && areas.join() !== "all"
    ? `SoCal WCS Calendar (${areas.map((id) => AREAS[id]).join(", ")})`
    : "SoCal WCS Calendar";
  const stamp = utcStamp(Date.now());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SoCal WCS Calendar//Feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    `X-WR-CALDESC:${escapeText("West Coast Swing classes and socials across Southern California.")}`,
    `X-WR-TIMEZONE:${TIME_ZONE}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
    "X-PUBLISHED-TTL:PT6H",
  ];
  events.forEach((ev) => {
    eventLines(ev, stamp).forEach((line) => lines.push(line));
  });
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ---- Handler -------------------------------------------------------------------

module.exports = async function handler(req, res) {
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  const areas = readAreas(query.get("areas"));

  const apiKey = process.env.socalwcscalendar || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.error("socalwcscalendar (Google API key) is not set");
    res.statusCode = 502;
    res.setHeader("Cache-Control", "no-store");
    return res.end("The calendar isn't configured yet.");
  }

  try {
    const today = todayLa();
    const events = await fetchEvents(apiKey, addDays(today, -DAYS_BACK), addDays(today, DAYS_AHEAD));
    const body = buildCalendar(events.filter((ev) => matches(ev, areas)), areas);
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="socal-wcs-calendar.ics"');
    res.setHeader("Cache-Control", "s-maxage=3600, stale-while-revalidate=3600");
    return res.end(body);
  } catch (err) {
    console.error("Feed build failed:", err && err.message);
    res.statusCode = 502;
    res.setHeader("Cache-Control", "no-store");
    return res.end("Couldn't load events from Google Calendar.");
  }
};

// Exposed for local tests.
module.exports.buildCalendar = buildCalendar;
module.exports.readAreas = readAreas;
module.exports.matches = matches;
