/*
 * Cloudflare Worker entry point.
 *
 * Cloudflare serves the page files itself. Only /api/* and /stats reach
 * this file. It runs the same handlers Vercel uses (api/events.js and
 * api/feed.js) and caches their answers at the edge. Tap counting and the
 * stats page (src/stats.js), and the organizer form's emails
 * (src/submissions.js), only exist here, not on Vercel.
 *
 * Note: Cloudflare's cache does nothing on the temporary workers.dev
 * address. It starts working once a custom domain is attached.
 */
import events from "../api/events.js";
import feed from "../api/feed.js";
import { TapCounter, handleStats, handleTap } from "./stats.js";
import { handleSubmit } from "./submissions.js";

export { TapCounter };

// Only the listed parameters reach the handler and the cache key, so junk
// like ?fbclid=... can't create extra copies.
const ROUTES = {
  "/api/events": { handler: events, params: ["start", "end"], maxAge: 300 },
  "/api/feed": { handler: feed, params: ["areas"], maxAge: 3600 },
};

// Runs a Node-style (req, res) handler and returns a web Response.
async function run(handler, path) {
  const headers = new Headers();
  let body = "";
  const res = {
    statusCode: 200,
    setHeader(name, value) { headers.set(name, value); },
    end(text) { body = text || ""; },
  };
  await handler({ method: "GET", url: path }, res);
  return new Response(body, { status: res.statusCode, headers });
}

// Browsers and calendar apps always re-check; only the edge keeps a copy.
function forVisitor(response, isHead) {
  const out = new Response(isHead ? null : response.body, response);
  if (response.ok) out.headers.set("Cache-Control", "public, max-age=0, must-revalidate");
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/tap") return handleTap(request, env);
    if (url.pathname === "/stats") return handleStats(request, env);
    if (url.pathname === "/api/submit") return handleSubmit(request, env);

    const route = ROUTES[url.pathname];
    if (!route) return new Response("Not found", { status: 404 });

    const isHead = request.method === "HEAD";
    if (request.method !== "GET" && !isHead) {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    // Links inside the feed point at whichever address it was asked for on.
    process.env.SITE_URL = url.origin;

    const clean = new URL(url.pathname, url.origin);
    route.params.forEach((name) => {
      const value = url.searchParams.get(name);
      if (value) clean.searchParams.set(name, value);
    });

    const cache = caches.default;
    const key = new Request(clean.toString());
    const hit = await cache.match(key);
    if (hit) return forVisitor(hit, isHead);

    const fresh = await run(route.handler, clean.pathname + clean.search);
    if (fresh.ok) {
      const copy = new Response(fresh.clone().body, fresh);
      copy.headers.set("Cache-Control", `public, max-age=${route.maxAge}`);
      ctx.waitUntil(cache.put(key, copy));
    }
    return forVisitor(fresh, isHead);
  },
};
