/*
 * Events sent in by organizers.
 *
 *   POST /api/submit   emails one from add-event.html to Hans
 *
 * The details are only emailed. They are never stored or logged here, so
 * there's nothing on the site to leak. If the email can't be sent, the
 * organizer is told so and their answers stay in the form.
 *
 * The email goes to the address in the Cloudflare secret "notifyemail" (it
 * must be a verified destination address in Cloudflare Email Service).
 */
import { counter, todayLa } from "./stats.js";

const SENDER = { email: "events@socalwcscalendar.com", name: "SoCal WCS Calendar" };
const MAX_PER_DAY = 40; // keeps a spam run from flooding the inbox

// Same names as the inputs in add-event.html.
const FIELDS = [
  { id: "type", label: "Type", max: 40, required: true },
  { id: "event", label: "Event", max: 120, required: true },
  { id: "venue", label: "Venue and address", max: 250, required: true },
  { id: "dates", label: "Dates", max: 300, required: true },
  { id: "repeats", label: "Repeats", max: 40 },
  { id: "classes", label: "Classes", max: 300 },
  { id: "social", label: "Social", max: 200 },
  { id: "people", label: "Teachers and DJ", max: 300 },
  { id: "link", label: "Link", max: 400 },
  { id: "notes", label: "Notes", max: 1000 },
  { id: "name", label: "Sent by", max: 100, required: true },
  { id: "contact", label: "Contact", max: 150, required: true },
];

const NOT_SENT = "That didn't send. Your answers are still here, so please try again, or message me on Instagram.";

const reply = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// Trims every field. Returns { data } or { error }.
function readFields(input) {
  const data = {};
  for (const f of FIELDS) {
    const value = String(input[f.id] || "").replace(/\r\n?/g, "\n").trim();
    if (f.required && !value) return { error: `Please fill in: ${f.label}.` };
    if (value.length > f.max) return { error: `${f.label} is too long. Please keep it under ${f.max} characters.` };
    if (value) data[f.id] = value;
  }
  return { data };
}

export function buildEmail(data, to) {
  const lines = FIELDS.filter((f) => data[f.id]).map((f) => `${f.label}: ${data[f.id]}`);
  const message = {
    to,
    from: SENDER,
    subject: `${data.type}: ${data.event}`.replace(/\s+/g, " "),
    text: `${lines.join("\n")}\n\nNothing has been added to the calendar. This email is the only copy.\n`,
  };
  // Replying goes to the organizer when they left an email address.
  if (/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(data.contact)) message.replyTo = data.contact;
  return message;
}

export async function handleSubmit(request, env) {
  if (request.method !== "POST") return reply(405, { error: "Method not allowed" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return reply(403, { error: "Forbidden" });
  let input = null;
  try {
    const text = await request.text();
    if (text.length <= 12000) input = JSON.parse(text);
  } catch { /* not JSON */ }
  if (!input || typeof input !== "object") return reply(400, { error: NOT_SENT });

  // People can't see this field; bots fill it in. Pretend it worked.
  if (input.website) return reply(200, { ok: true });

  const { data, error } = readFields(input);
  if (error) return reply(400, { error });

  if (!env.EMAIL || !env.notifyemail) {
    console.error("Submission email isn't set up");
    return reply(503, { error: NOT_SENT });
  }
  // Only a number is kept: how many were sent today.
  if (!(await counter(env).underLimit(todayLa(), "submit", "form", MAX_PER_DAY))) {
    return reply(429, { error: "The form is full for today. Please message me on Instagram instead." });
  }
  try {
    await env.EMAIL.send(buildEmail(data, env.notifyemail));
  } catch (err) {
    console.error("Submission email failed:", (err && err.code) || "unknown error");
    return reply(502, { error: NOT_SENT });
  }
  return reply(200, { ok: true });
}
