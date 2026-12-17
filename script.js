(function () {
  "use strict";

  // ==== Calendar ===========================================================

  var CALENDAR_ID =
    "9132e0850ab892ff06a655c08f1d0099baaf05ec1ed99163a699ecba077c1bea@group.calendar.google.com";
  var PUBLIC_CALENDAR_URL =
    "https://calendar.google.com/calendar/embed?src=" +
    encodeURIComponent(CALENDAR_ID) +
    "&ctz=America%2FLos_Angeles";
  var TIME_ZONE = "America/Los_Angeles";
  var FILTER_KEY = "socalwcs.filter"; // old single-area choice, read once to migrate
  var REGIONS_KEY = "socalwcs.regions";
  var EMPTY_TEXT = "No dances listed for this week yet. Check back Sunday.";
  var LIST_CHUNK_DAYS = 28; // the List view loads four weeks at a time

  var WHEN = [
    { id: "any", label: "Any time" },
    { id: "tonight", label: "Tonight" },
    { id: "weekend", label: "This weekend" }
  ];

  var FILTERS = [
    { id: "all", label: "All" },
    { id: "la", label: "LA" },
    { id: "valley", label: "Valley" },
    { id: "oc", label: "OC" },
    { id: "sd", label: "SD" },
    { id: "oceanside", label: "Oceanside" },
    { id: "online", label: "Online" },
    // These two get their own line.
    { id: "usconvention", label: "US Conventions", line: 2 },
    { id: "internationalconvention", label: "International Conventions", line: 2 }
  ];

  // Tag -> pill label, shown on cards when the event has the tag.
  var PILLS = [
    { tag: "weekly", label: "Weekly" },
    { tag: "twiceamonth", label: "Twice a Month" },
    { tag: "monthly", label: "Monthly" },
    { tag: "spotlight", label: "Spotlight" },
    { tag: "specialnight", label: "Special Night" },
    { tag: "convention", label: "Convention" }
  ];

  var desktopQuery = window.matchMedia("(min-width: 768px)");
  var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  var root = document.getElementById("cal");
  if (!root) return;

  var els = {
    body: document.getElementById("cal-body"),
    label: document.getElementById("cal-label"),
    prev: document.getElementById("cal-prev"),
    next: document.getElementById("cal-next"),
    filters: document.getElementById("cal-filters"),
    when: document.getElementById("cal-when"),
    subscribeLinks: document.querySelectorAll("[data-subscribe]"),
    subscribeHint: document.getElementById("subscribe-hint"),
    viewButtons: root.querySelectorAll(".view-btn")
  };

  // ---- Small helpers -----------------------------------------------------

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // Vercel Web Analytics counts a new page only when the path changes, and
  // custom events need a paid plan. So meaningful taps are reported as
  // virtual pages (e.g. /week, /event/westie-pit). Visitors who do one of
  // these no longer count as a bounce, and the Pages list shows which
  // views and events people open. The address bar never changes.
  function trackPage(path) {
    try {
      if (typeof window.va === "function") window.va("pageview", { path: path });
    } catch (e) {
      /* analytics blocked */
    }
  }

  function slug(text) {
    return String(text || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "event";
  }

  // Dates are "YYYY-MM-DD" strings. Math is done in UTC so DST and the
  // viewer's own time zone never shift a day.
  function toDate(ymd) {
    var p = ymd.split("-");
    return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
  }

  function toYmd(date) {
    return date.toISOString().slice(0, 10);
  }

  function addDays(ymd, days) {
    var d = toDate(ymd);
    d.setUTCDate(d.getUTCDate() + days);
    return toYmd(d);
  }

  function mondayOf(ymd) {
    var weekday = (toDate(ymd).getUTCDay() + 6) % 7; // Monday = 0
    return addDays(ymd, -weekday);
  }

  function sundayOf(ymd) {
    return addDays(ymd, -toDate(ymd).getUTCDay()); // Sunday = 0
  }

  function fmt(ymd, options) {
    options.timeZone = "UTC";
    return toDate(ymd).toLocaleDateString("en-US", options);
  }

  // Today's date in Los Angeles, whatever the visitor's time zone.
  function todayLa() {
    var p = {};
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    })
      .formatToParts(new Date())
      .forEach(function (part) {
        p[part.type] = part.value;
      });
    return p.year + "-" + p.month + "-" + p.day;
  }

  // "19:30" -> "7:30 PM"
  function clock(hhmm) {
    var h = +hhmm.slice(0, 2);
    var m = hhmm.slice(3, 5);
    var suffix = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return h + ":" + m + " " + suffix;
  }

  // First time in free text: "7:00 Beginner, 8:00 Int" -> "7:00"
  function firstTime(text) {
    var m = /\b(\d{1,2}(?::\d{2})?)\s*(am|pm)?\b/i.exec(text || "");
    return m ? m[1] + (m[2] ? " " + m[2].toUpperCase() : "") : null;
  }

  // "Conventions" -> "convention", "Beginner Friendly" -> "beginnerfriendly"
  function normTag(tag) {
    var t = String(tag).toLowerCase().replace(/[^a-z0-9]/g, "");
    return t.length > 3 && /s$/.test(t) ? t.slice(0, -1) : t;
  }

  function hasTag(ev, tag) {
    return ev.normTags.indexOf(tag) !== -1;
  }

  // International conventions are listed below everything else on a day.
  function isAbroad(ev) {
    return hasTag(ev, "internationalconvention");
  }

  function rangeLabel(first, last, includeWeekday) {
    var opts = includeWeekday
      ? { weekday: "short", month: "short", day: "numeric" }
      : { month: "short", day: "numeric" };
    if (first === last) return fmt(first, opts);
    var sameMonth = first.slice(0, 7) === last.slice(0, 7);
    var end = sameMonth && !includeWeekday ? fmt(last, { day: "numeric" }) : fmt(last, opts);
    return fmt(first, opts) + " – " + end;
  }

  // ---- Data --------------------------------------------------------------

  var cache = {};

  function enrich(ev) {
    ev.normTags = (ev.tags || []).map(normTag);
    ev.firstDay = ev.allDay ? ev.start : ev.start.slice(0, 10);
    // All-day end dates are exclusive. Timed events sit on their start day.
    ev.lastDay = ev.allDay ? addDays(ev.end, -1) : ev.firstDay;
    if (ev.lastDay < ev.firstDay) ev.lastDay = ev.firstDay;

    if (hasTag(ev, "spotlight") || hasTag(ev, "specialnight")) ev.type = "special";
    else if (hasTag(ev, "convention")) ev.type = "convention";
    else if (hasTag(ev, "workshop") || hasTag(ev, "online")) ev.type = "workshop";
    else if (hasTag(ev, "monthly") || hasTag(ev, "twiceamonth")) ev.type = "monthly";
    else ev.type = "weekly";
    return ev;
  }

  function loadRange(start, end) {
    var key = start + "|" + end;
    if (!cache[key]) {
      cache[key] = fetch("/api/events?start=" + start + "&end=" + end)
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (data) {
          return (data.events || []).map(enrich);
        })
        .catch(function (err) {
          delete cache[key]; // allow a retry
          throw err;
        });
    }
    return cache[key];
  }

  // ---- State -------------------------------------------------------------

  var today = todayLa();

  function isFilterId(id) {
    for (var i = 0; i < FILTERS.length; i++) {
      if (FILTERS[i].id === id && id !== "all") return true;
    }
    return false;
  }

  // The areas a visitor picked, remembered in this browser. Empty = All.
  function readRegions() {
    try {
      var saved = window.localStorage.getItem(REGIONS_KEY);
      if (saved) {
        var list = JSON.parse(saved);
        if (Array.isArray(list)) {
          // Conventions used to be one chip. Keep both kinds picked.
          if (list.indexOf("convention") !== -1) list = list.concat("usconvention", "internationalconvention");
          return list.filter(function (id, i) { return isFilterId(id) && list.indexOf(id) === i; });
        }
      }
      var old = window.localStorage.getItem(FILTER_KEY);
      if (isFilterId(old)) return [old];
    } catch (e) {
      /* storage blocked or bad JSON */
    }
    return [];
  }

  function saveRegions(list) {
    try {
      window.localStorage.setItem(REGIONS_KEY, JSON.stringify(list));
    } catch (e) {
      /* storage blocked */
    }
  }

  // A link like #event=abc123&day=2026-12-19 opens that event.
  function readLink() {
    var params = {};
    String(window.location.hash || "")
      .replace(/^#/, "")
      .split("&")
      .forEach(function (pair) {
        var i = pair.indexOf("=");
        if (i > 0) params[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1));
      });
    if (!params.event || !/^\d{4}-\d{2}-\d{2}$/.test(params.day || "")) return null;
    return { id: params.event, day: params.day };
  }

  var link = readLink();

  var state = {
    view: desktopQuery.matches ? "month" : "list",
    weekStart: mondayOf(today),
    month: today.slice(0, 7) + "-01",
    regions: readRegions(),
    when: "any",
    listChunks: 1,
    scrollTo: null,
    openEvent: null,
    linkedId: null // the shared event: shown whatever areas are picked
  };
  if (link) {
    state.view = "week";
    state.weekStart = mondayOf(link.day);
    state.scrollTo = link.day;
    state.openEvent = link.id;
    state.linkedId = link.id;
  }
  var renderId = 0;

  function matchesFilter(ev) {
    if (ev.id === state.linkedId) return true;
    if (!state.regions.length) return !hasTag(ev, "online");
    return state.regions.some(function (id) {
      return hasTag(ev, id);
    });
  }

  // First and last day the List view covers.
  function listRange() {
    if (state.when === "tonight") return [today, today];
    if (state.when === "weekend") {
      // The weekend runs Thursday through Sunday. From Thursday on, it starts today.
      var dow = toDate(today).getUTCDay(); // Sunday = 0
      if (dow === 0) return [today, today];
      if (dow >= 4) return [today, addDays(today, 7 - dow)];
      var thursday = addDays(today, 4 - dow);
      return [thursday, addDays(thursday, 3)];
    }
    return [today, addDays(today, LIST_CHUNK_DAYS * state.listChunks - 1)];
  }

  // The API takes at most 100 days, so long ranges load in four-week pieces.
  function loadMany(start, end) {
    var parts = [];
    for (var from = start; from <= end; from = addDays(from, LIST_CHUNK_DAYS)) {
      var to = addDays(from, LIST_CHUNK_DAYS - 1);
      parts.push(loadRange(from, to < end ? to : end));
    }
    return Promise.all(parts).then(function (lists) {
      var seen = {};
      var all = [];
      lists.forEach(function (list) {
        list.forEach(function (ev) {
          if (seen[ev.id]) return; // a convention can overlap two pieces
          seen[ev.id] = true;
          all.push(ev);
        });
      });
      return all;
    });
  }

  // ---- Shared UI ---------------------------------------------------------

  function renderToolbar() {
    for (var i = 0; i < els.viewButtons.length; i++) {
      var btn = els.viewButtons[i];
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-view") === state.view));
    }

    var noun = state.view === "week" ? "week" : "month";
    els.prev.setAttribute("aria-label", "Previous " + noun);
    els.next.setAttribute("aria-label", "Next " + noun);
    // The List view scrolls instead of paging.
    els.prev.hidden = els.next.hidden = state.view === "list";

    if (state.view === "list") {
      var range = listRange();
      if (state.when === "tonight") {
        els.label.textContent = "Tonight · " + fmt(today, { weekday: "short", month: "short", day: "numeric" });
      } else if (state.when === "weekend") {
        els.label.textContent = "This weekend · " + rangeLabel(range[0], range[1], false);
      } else {
        els.label.textContent = "Coming up";
      }
    } else if (state.view === "week") {
      var last = addDays(state.weekStart, 6);
      var label = rangeLabel(state.weekStart, last, false);
      if (last.slice(0, 4) !== today.slice(0, 4)) label += ", " + last.slice(0, 4);
      els.label.textContent = label;
    } else {
      els.label.textContent = fmt(state.month, { month: "long", year: "numeric" });
    }
  }

  function renderFilters() {
    els.when.textContent = "";
    WHEN.forEach(function (w) {
      var btn = el("button", "chip-btn", w.label);
      btn.type = "button";
      btn.setAttribute("data-when", w.id);
      btn.setAttribute("aria-pressed", String(state.view === "list" && w.id === state.when));
      els.when.appendChild(btn);
    });

    els.filters.textContent = "";
    var areaLine = els.filters.appendChild(el("div", "filters"));
    var conventionLine = els.filters.appendChild(el("div", "filters"));
    FILTERS.forEach(function (f) {
      var on = f.id === "all" ? !state.regions.length : state.regions.indexOf(f.id) !== -1;
      var btn = el("button", "chip-btn", f.label);
      btn.type = "button";
      btn.setAttribute("data-filter", f.id);
      btn.setAttribute("aria-pressed", String(on));
      (f.line === 2 ? conventionLine : areaLine).appendChild(btn);
    });
    renderSubscribe();
  }

  // The Add to calendar buttons follow the area chips: with areas picked,
  // they subscribe to a feed of just those areas (api/feed.js).
  function renderSubscribe() {
    var picked = FILTERS.filter(function (f) {
      return f.id !== "all" && state.regions.indexOf(f.id) !== -1;
    });
    var query = picked.length
      ? "?areas=" + picked.map(function (f) { return f.id; }).join(",")
      : "";
    for (var i = 0; i < els.subscribeLinks.length; i++) {
      var a = els.subscribeLinks[i];
      a.href = a.getAttribute("data-subscribe") + query;
    }
    if (els.subscribeHint) {
      var names = picked.map(function (f) { return f.label; });
      var list = names.length > 1
        ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1]
        : names[0];
      els.subscribeHint.textContent = picked.length
        ? "Adds only " + list + "."
        : "Adds every SoCal dance.";
    }
  }

  function showStatus(text, className) {
    els.body.textContent = "";
    var p = el("p", "cal-status" + (className ? " " + className : ""), text);
    p.setAttribute("role", "status");
    els.body.appendChild(p);
    return p;
  }

  function showError() {
    var p = showStatus("We couldn't load the dance calendar right now. ", "cal-error");
    p.setAttribute("role", "alert");
    var a = el("a", null, "View it on Google Calendar");
    a.href = PUBLIC_CALENDAR_URL;
    a.target = "_blank";
    a.rel = "noopener";
    p.appendChild(a);
    p.appendChild(document.createTextNode(" instead."));
  }

  // keepContent: leave what's on screen while loading (for "Show more").
  function render(keepContent) {
    closePopover(false);
    renderToolbar();
    renderFilters();
    var id = ++renderId;
    var start, end;

    if (state.view === "list") {
      var range = listRange();
      start = range[0];
      end = range[1];
    } else if (state.view === "week") {
      start = state.weekStart;
      end = addDays(start, 6);
    } else {
      start = sundayOf(state.month);
      var monthEnd = addDays(addDays(state.month, 32).slice(0, 7) + "-01", -1);
      end = addDays(sundayOf(monthEnd), 6);
    }

    els.body.setAttribute("aria-busy", "true");
    var loading = window.setTimeout(function () {
      if (id === renderId && !keepContent) showStatus("Loading dances…", "cal-loading");
    }, 120);

    var load = state.view === "list" ? loadMany(start, end) : loadRange(start, end);
    load.then(
      function (events) {
        if (id !== renderId) return;
        window.clearTimeout(loading);
        els.body.removeAttribute("aria-busy");
        var visible = events.filter(matchesFilter);
        if (state.view === "list") renderList(visible, start, end);
        else if (state.view === "week") renderWeek(visible, start, end);
        else renderMonth(visible, start, end);
      },
      function () {
        if (id !== renderId) return;
        window.clearTimeout(loading);
        els.body.removeAttribute("aria-busy");
        showError();
      }
    );
  }

  // ---- Week view ---------------------------------------------------------

  function byTime(a, b) {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (a.allDay && isAbroad(a) !== isAbroad(b)) return isAbroad(a) ? 1 : -1;
    return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
  }

  // Day sections with event cards. Multi-day events show once, on their first
  // day inside the range. Returns null when nothing falls in the range.
  function dayList(events, start, end) {
    var days = {};
    events.forEach(function (ev) {
      if (ev.lastDay < start || ev.firstDay > end) return;
      var day = ev.firstDay < start ? start : ev.firstDay;
      (days[day] = days[day] || []).push(ev);
    });

    var keys = Object.keys(days).sort();
    if (!keys.length) return null;

    var list = el("div", "week");
    keys.forEach(function (day) {
      var section = el("section", "day");
      section.id = "day-" + day;
      var heading = el("h3", "day-heading", fmt(day, { weekday: "long", month: "short", day: "numeric" }));
      if (day === today) heading.appendChild(el("span", "today-tag", "Today"));
      section.appendChild(heading);
      days[day].sort(byTime).forEach(function (ev) {
        section.appendChild(eventCard(ev));
      });
      list.appendChild(section);
    });
    return { list: list, keys: keys };
  }

  function renderList(events, start, end) {
    els.body.textContent = "";
    var built = dayList(events, start, end);

    if (!built) {
      var empty =
        state.when === "tonight" ? "No dances listed for tonight."
        : state.when === "weekend" ? "No dances listed for this weekend yet."
        : "No dances listed yet. Check back Sunday.";
      showStatus(empty, "empty");
    } else {
      els.body.appendChild(built.list);
    }

    if (state.when === "any") {
      var more = el("button", "list-more", "Show the next 4 weeks");
      more.type = "button";
      more.setAttribute("data-list-more", "");
      els.body.appendChild(more);
    }
  }

  function renderWeek(events, start, end) {
    els.body.textContent = "";

    var built = dayList(events, start, end);
    if (!built) {
      showStatus(EMPTY_TEXT, "empty");
      state.scrollTo = null;
      state.openEvent = null;
      return;
    }
    var keys = built.keys;
    var list = built.list;
    els.body.appendChild(list);

    if (state.openEvent && openShared(state.openEvent)) {
      state.scrollTo = null;
    }
    state.openEvent = null;

    if (state.scrollTo) {
      // Scroll to that day, or the next day that has events.
      var target = null;
      for (var i = 0; i < keys.length && !target; i++) {
        if (keys[i] >= state.scrollTo) target = document.getElementById("day-" + keys[i]);
      }
      state.scrollTo = null;
      (target || list).scrollIntoView({ block: "start", behavior: reducedMotion.matches ? "auto" : "smooth" });
    }
  }

  function timeLine(ev) {
    var parts = [];
    if (ev.allDay) {
      parts.push(ev.firstDay === ev.lastDay ? "All day" : rangeLabel(ev.firstDay, ev.lastDay, true));
    }
    var classTime = firstTime(ev.classes);
    var socialTime = firstTime(ev.social);
    if (classTime) parts.push("Classes " + classTime);
    if (socialTime) parts.push("Social " + socialTime);
    if (!ev.allDay && !classTime && !socialTime) {
      var startClock = clock(ev.start.slice(11, 16));
      var endClock = clock(ev.end.slice(11, 16));
      parts.push(startClock === endClock ? startClock : startClock + " – " + endClock);
    }
    return parts.join(" · ");
  }

  function peopleLine(ev) {
    var parts = [];
    if (ev.teaching) parts.push(ev.teaching);
    if (ev.dj) parts.push(/^dj\b/i.test(ev.dj) ? ev.dj : "DJ " + ev.dj);
    return parts.join(" · ");
  }

  function pinIcon() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "pin");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12zm0-9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z");
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    return svg;
  }

  function compact(ymdOrIso) {
    return ymdOrIso.replace(/[-:]/g, "");
  }

  function googleCalendarLink(ev) {
    var dates = ev.allDay
      ? compact(ev.start) + "/" + compact(ev.end)
      : compact(ev.start.slice(0, 19)) + "/" + compact(ev.end.slice(0, 19));
    var details = [ev.note, ev.classes && "Classes: " + ev.classes, ev.social && "Social: " + ev.social,
      ev.teaching && "Teaching: " + ev.teaching, ev.dj && "DJ: " + ev.dj, ev.info]
      .filter(Boolean)
      .join("\n");
    var params = [
      "action=TEMPLATE",
      "text=" + encodeURIComponent(ev.title + (ev.city ? " | " + ev.city : "")),
      "dates=" + dates,
      "ctz=" + encodeURIComponent(TIME_ZONE)
    ];
    if (details) params.push("details=" + encodeURIComponent(details));
    if (ev.location) params.push("location=" + encodeURIComponent(ev.location));
    return "https://calendar.google.com/calendar/render?" + params.join("&");
  }

  function linkButton(text, href) {
    var a = el("a", "detail-link", text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    return a;
  }

  var cardCount = 0;

  function eventCard(ev) {
    var card = el("article", "event type-" + ev.type);
    card.setAttribute("data-event-id", ev.id);
    var detailsId = "event-details-" + ++cardCount;

    var summary = el("button", "event-summary");
    summary.type = "button";
    summary.setAttribute("aria-expanded", "false");
    summary.setAttribute("aria-controls", detailsId);

    var top = el("span", "event-top");
    top.appendChild(el("span", "event-title", ev.title));
    PILLS.forEach(function (p) {
      if (hasTag(ev, p.tag)) top.appendChild(el("span", "pill pill-" + p.tag, p.label));
    });
    summary.appendChild(top);

    var spot = ev.venue || ev.location;
    var sameCity = spot && ev.city && spot.trim().toLowerCase() === ev.city.trim().toLowerCase();
    var place = (sameCity ? [spot] : [spot, ev.city]).filter(Boolean).join(", ");
    if (place) {
      var where = el("span", "event-line event-place");
      where.appendChild(pinIcon());
      where.appendChild(el("span", null, place));
      summary.appendChild(where);
    }

    var when = timeLine(ev);
    if (when) summary.appendChild(el("span", "event-line event-time", when));

    var people = peopleLine(ev);
    if (people) summary.appendChild(el("span", "event-line event-people", people));

    var chevron = el("span", "chevron");
    chevron.setAttribute("aria-hidden", "true");
    summary.appendChild(chevron);
    card.appendChild(summary);

    // Details, built on first open.
    var details = el("div", "event-details");
    details.id = detailsId;
    details.hidden = true;
    card.appendChild(details);

    summary.addEventListener("click", function (e) {
      var open = summary.getAttribute("aria-expanded") === "true";
      // Count only real taps, not a shared link opening the card for them.
      if (!open && e.isTrusted) trackPage("/event/" + slug(ev.title));
      if (!open && !details.firstChild) fillDetails(details, ev);
      summary.setAttribute("aria-expanded", String(!open));
      details.hidden = open;
      card.classList.toggle("is-open", !open);
    });

    return card;
  }

  function fillDetails(box, ev) {
    if (ev.note) box.appendChild(el("p", "detail-note", ev.note));

    var rows = [
      ["Classes", ev.classes],
      ["Social", ev.social]
    ];
    var hasRows = rows.some(function (r) { return r[1]; });
    if (hasRows) {
      var dl = el("dl", "detail-rows");
      rows.forEach(function (r) {
        if (!r[1]) return;
        dl.appendChild(el("dt", null, r[0]));
        var dd = el("dd");
        r[1].split(/\s*;\s*/).forEach(function (part, i) {
          if (i) dd.appendChild(el("br"));
          dd.appendChild(document.createTextNode(part));
        });
        dl.appendChild(dd);
      });
      box.appendChild(dl);
    }

    var links = el("div", "detail-links");
    if (ev.location) {
      links.appendChild(linkButton("Directions",
        "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(ev.location)));
    }
    if (ev.info) links.appendChild(linkButton("Info", ev.info));
    links.appendChild(linkButton("Add to Google Calendar", googleCalendarLink(ev)));
    links.appendChild(shareButton(ev));
    box.appendChild(links);
  }

  // ---- Sharing -----------------------------------------------------------

  function shareUrl(ev) {
    var base = window.location.href.split("#")[0];
    return base + "#event=" + encodeURIComponent(ev.id) + "&day=" + ev.firstDay;
  }

  function shareText(ev) {
    var when = ev.allDay && ev.firstDay !== ev.lastDay
      ? rangeLabel(ev.firstDay, ev.lastDay, true)
      : fmt(ev.firstDay, { weekday: "short", month: "short", day: "numeric" });
    return [ev.title + (ev.city ? " in " + ev.city : ""), when, timeLine(ev)].filter(Boolean).join(" · ");
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = el("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        /* not supported */
      }
      document.body.removeChild(area);
      if (ok) resolve();
      else reject(new Error("copy failed"));
    });
  }

  function shareButton(ev) {
    var btn = el("button", "detail-link share-btn", "Share");
    btn.type = "button";
    btn.setAttribute("aria-label", "Share " + ev.title);
    var resetTimer = null;

    function flash(text) {
      btn.textContent = text;
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(function () {
        btn.textContent = "Share";
      }, 2000);
    }

    btn.addEventListener("click", function () {
      var url = shareUrl(ev);
      if (navigator.share) {
        navigator.share({ title: ev.title, text: shareText(ev), url: url }).catch(function (err) {
          if (err && err.name === "AbortError") return; // closed the share sheet
          copyText(url).then(function () { flash("Link copied"); }, function () { flash("Couldn't share"); });
        });
        return;
      }
      copyText(url).then(
        function () { flash("Link copied"); },
        function () { flash("Couldn't copy"); }
      );
    });
    return btn;
  }

  // Opens the card a shared link points to. Returns false if it isn't shown.
  function openShared(id) {
    var cards = els.body.querySelectorAll(".event");
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute("data-event-id") !== id) continue;
      var card = cards[i];
      var summary = card.querySelector(".event-summary");
      if (summary.getAttribute("aria-expanded") !== "true") summary.click();
      card.classList.add("is-linked");
      card.scrollIntoView({ block: "center", behavior: reducedMotion.matches ? "auto" : "smooth" });
      summary.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  // ---- Month view --------------------------------------------------------

  var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MAX_LINES = 5; // lines per day on wider screens, "+N more" included
  var MAX_LANES = MAX_LINES - 1; // bar lanes; the last line is kept for "+N more"
  var MAX_DOTS = 3; // dots per day on phones

  var popover = null; // { box, day, opener }

  // "19:30" -> "7:30p", "19:00" -> "7p"
  function shortClock(hhmm) {
    var h = +hhmm.slice(0, 2);
    var m = hhmm.slice(3, 5);
    var suffix = h >= 12 ? "p" : "a";
    h = h % 12 || 12;
    return h + (m === "00" ? "" : ":" + m) + suffix;
  }

  // Last day an event covers in the month grid. A timed event that ends in the
  // small hours (a social running to 1 AM) still belongs to its start day.
  function monthLastDay(ev) {
    if (ev.allDay) return ev.lastDay;
    var endDay = ev.end.slice(0, 10);
    if (ev.end.slice(11, 16) < "06:00") endDay = addDays(endDay, -1);
    return endDay > ev.firstDay ? endDay : ev.firstDay;
  }

  function dot(ev) {
    var d = el("span", "month-dot type-" + ev.type);
    d.setAttribute("aria-hidden", "true");
    return d;
  }

  function itemLine(ev, className) {
    var line = el("span", className + " type-" + ev.type);
    line.appendChild(dot(ev));
    if (ev.span) {
      line.appendChild(el("span", "month-item-time", rangeLabel(ev.firstDay, ev.monthLast, false)));
    } else if (!ev.allDay) {
      line.appendChild(el("span", "month-item-time", shortClock(ev.start.slice(11, 16))));
    }
    line.appendChild(el("span", "month-item-title", ev.title));
    return line;
  }

  function renderMonth(events, start, end) {
    closePopover(false);
    els.body.textContent = "";

    var bars = [];
    var singles = {};
    events.forEach(function (ev) {
      ev.monthLast = monthLastDay(ev);
      ev.span = ev.monthLast > ev.firstDay;
      if (ev.monthLast < start || ev.firstDay > end) return;
      if (ev.span) bars.push(ev);
      else (singles[ev.firstDay] = singles[ev.firstDay] || []).push(ev);
    });
    bars.sort(function (a, b) {
      if (isAbroad(a) !== isAbroad(b)) return isAbroad(a) ? 1 : -1;
      if (a.firstDay !== b.firstDay) return a.firstDay < b.firstDay ? -1 : 1;
      if (a.monthLast !== b.monthLast) return a.monthLast > b.monthLast ? -1 : 1;
      return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
    });

    var grid = el("div", "month");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", fmt(state.month, { month: "long", year: "numeric" }));

    var head = el("div", "month-head");
    head.setAttribute("aria-hidden", "true");
    WEEKDAYS.forEach(function (name) {
      head.appendChild(el("div", "month-weekday", name));
    });
    grid.appendChild(head);

    var monthKey = state.month.slice(0, 7);
    for (var weekStart = start; weekStart <= end; weekStart = addDays(weekStart, 7)) {
      grid.appendChild(renderMonthWeek(weekStart, bars, singles, monthKey));
    }

    els.body.appendChild(grid);
  }

  function renderMonthWeek(weekStart, bars, singles, monthKey) {
    var weekEnd = addDays(weekStart, 6);
    var row = el("div", "month-week");
    var days = [];
    for (var i = 0; i < 7; i++) days.push(addDays(weekStart, i));

    // Bars: one segment per week row, each on its own lane for every day.
    var segments = [];
    bars.forEach(function (ev) {
      if (ev.monthLast < weekStart || ev.firstDay > weekEnd) return;
      var from = ev.firstDay < weekStart ? weekStart : ev.firstDay;
      var to = ev.monthLast > weekEnd ? weekEnd : ev.monthLast;
      // First free lane. International conventions also stay below every
      // other bar they share a day with.
      var taken = {};
      var lane = 0;
      segments.forEach(function (s) {
        if (s.from > to || s.to < from) return;
        taken[s.lane] = true;
        if (isAbroad(ev) && !isAbroad(s.ev)) lane = Math.max(lane, s.lane + 1);
      });
      while (taken[lane]) lane++;
      segments.push({ ev: ev, from: from, to: to, lane: lane });
    });

    // Per day: what's shown, and where single-day lines start.
    var rows = 0;
    var plans = days.map(function (day) {
      var dayBars = segments.filter(function (s) {
        return s.from <= day && s.to >= day;
      });
      var list = (singles[day] || []).sort(byTime);
      var firstFree = 0;
      var hidden = 0;
      dayBars.forEach(function (s) {
        if (s.lane < MAX_LANES) firstFree = Math.max(firstFree, s.lane + 1);
        else hidden++;
      });
      var slots = MAX_LINES - firstFree;
      var shown = hidden === 0 && list.length <= slots ? list.length : Math.min(list.length, slots - 1);
      var more = hidden + list.length - shown;
      rows = Math.max(rows, firstFree + shown + (more ? 1 : 0));
      return {
        day: day,
        all: dayBars.map(function (s) { return s.ev; }).concat(list),
        singles: list,
        firstFree: firstFree,
        shown: shown,
        more: more
      };
    });

    row.style.setProperty(
      "--rows",
      rows ? "auto repeat(" + rows + ", var(--lane)) minmax(4px, 1fr)" : "auto minmax(0, 1fr)"
    );

    // Day cells (the gridlines and the click target), behind everything else.
    plans.forEach(function (plan, col) {
      var day = plan.day;
      var count = plan.all.length;
      var cell = el("button", "month-cell");
      cell.type = "button";
      cell.style.gridColumn = String(col + 1);
      cell.setAttribute("data-day", day);
      if (day.slice(0, 7) !== monthKey) cell.classList.add("is-outside");
      if (day === today) {
        cell.classList.add("is-today");
        cell.setAttribute("aria-current", "date");
      }
      cell.setAttribute(
        "aria-label",
        fmt(day, { weekday: "long", month: "long", day: "numeric" }) +
          (count ? ", " + count + (count === 1 ? " dance" : " dances") : ", no dances") +
          ". Show week."
      );
      row.appendChild(cell);

      var num = el("span", "month-num", String(+day.slice(8)));
      num.style.gridColumn = String(col + 1);
      if (day === today) num.classList.add("is-today");
      if (day.slice(0, 7) !== monthKey) num.classList.add("is-outside");
      num.setAttribute("aria-hidden", "true");
      row.appendChild(num);
    });

    // Multi-day bars.
    segments.forEach(function (s) {
      if (s.lane >= MAX_LANES) return;
      var ev = s.ev;
      var bar = el("button", "month-bar type-" + ev.type);
      bar.type = "button";
      bar.setAttribute("data-day", s.from);
      bar.style.gridColumn = days.indexOf(s.from) + 1 + " / " + (days.indexOf(s.to) + 2);
      bar.style.gridRow = String(s.lane + 2);
      if (ev.firstDay < s.from) bar.classList.add("is-cont-left");
      if (ev.monthLast > s.to) bar.classList.add("is-cont-right");
      bar.setAttribute("aria-label", ev.title + ", " + rangeLabel(ev.firstDay, ev.monthLast, true) + ". Show week.");
      bar.appendChild(el("span", "month-bar-title", ev.title));
      row.appendChild(bar);
    });

    // Single-day lines, "+N more", and the phone dots.
    plans.forEach(function (plan, col) {
      plan.singles.slice(0, plan.shown).forEach(function (ev, k) {
        var line = itemLine(ev, "month-item");
        line.setAttribute("aria-hidden", "true");
        line.style.gridColumn = String(col + 1);
        line.style.gridRow = String(plan.firstFree + k + 2);
        row.appendChild(line);
      });

      if (plan.more) {
        var more = moreButton(plan, plan.more, "month-more is-wide");
        more.style.gridColumn = String(col + 1);
        more.style.gridRow = String(plan.firstFree + plan.shown + 2);
        row.appendChild(more);
      }

      if (plan.all.length) {
        var dots = el("span", "month-dots");
        dots.style.gridColumn = String(col + 1);
        plan.all.slice(0, MAX_DOTS).forEach(function (ev) {
          dots.appendChild(dot(ev));
        });
        if (plan.all.length > MAX_DOTS) {
          dots.appendChild(moreButton(plan, plan.all.length - MAX_DOTS, "month-more is-phone"));
        }
        row.appendChild(dots);
      }
    });

    return row;
  }

  function moreButton(plan, n, className) {
    var btn = el("button", className, (className.indexOf("is-phone") !== -1 ? "+" + n : "+" + n + " more"));
    btn.type = "button";
    btn.setAttribute("data-more", plan.day);
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute(
      "aria-label",
      n + " more on " + fmt(plan.day, { weekday: "long", month: "long", day: "numeric" })
    );
    btn._plan = plan;
    return btn;
  }

  // ---- "+N more" popover -------------------------------------------------

  function openPopover(btn) {
    var plan = btn._plan;
    var reopen = popover && popover.day === plan.day && popover.opener === btn;
    closePopover(false);
    if (reopen) return; // second click on the same button closes it

    var box = el("div", "month-pop");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", fmt(plan.day, { weekday: "long", month: "long", day: "numeric" }));
    box.tabIndex = -1;

    var top = el("div", "month-pop-head");
    top.appendChild(el("span", "month-pop-date", fmt(plan.day, { weekday: "short", month: "short", day: "numeric" })));
    var close = el("button", "month-pop-close", "×");
    close.type = "button";
    close.setAttribute("data-close", "");
    close.setAttribute("aria-label", "Close");
    top.appendChild(close);
    box.appendChild(top);

    var list = el("ul", "month-pop-list");
    plan.all.forEach(function (ev) {
      var li = el("li");
      li.appendChild(itemLine(ev, "month-pop-item"));
      list.appendChild(li);
    });
    box.appendChild(list);

    var open = el("button", "month-pop-week", "Show this week");
    open.type = "button";
    open.setAttribute("data-day", plan.day);
    box.appendChild(open);

    els.body.appendChild(box);

    // Center over the day's cell, kept inside the calendar.
    var cell = btn.closest(".month-week").querySelector('.month-cell[data-day="' + plan.day + '"]');
    var bodyRect = els.body.getBoundingClientRect();
    var cellRect = cell.getBoundingClientRect();
    var width = box.offsetWidth;
    var left = cellRect.left - bodyRect.left + cellRect.width / 2 - width / 2;
    left = Math.max(0, Math.min(left, bodyRect.width - width));
    box.style.left = left + "px";
    box.style.top = cellRect.top - bodyRect.top + "px";

    btn.setAttribute("aria-expanded", "true");
    popover = { box: box, day: plan.day, opener: btn };
    box.focus();
  }

  function closePopover(returnFocus) {
    if (!popover) return;
    var p = popover;
    popover = null;
    p.opener.setAttribute("aria-expanded", "false");
    if (p.box.parentNode) p.box.parentNode.removeChild(p.box);
    if (returnFocus && document.contains(p.opener)) p.opener.focus();
  }

  document.addEventListener("keydown", function (e) {
    if (popover && e.key === "Escape") closePopover(true);
  });

  document.addEventListener("pointerdown", function (e) {
    if (!popover) return;
    if (popover.box.contains(e.target)) return;
    if (e.target.closest && e.target.closest("[data-more]") === popover.opener) return;
    closePopover(false);
  });

  // ---- Events ------------------------------------------------------------

  root.addEventListener("click", function (e) {
    var target = e.target.closest ? e.target.closest("button") : null;
    if (!target || !root.contains(target)) return;

    if (target.hasAttribute("data-close")) {
      closePopover(true);
      return;
    }

    var moreDay = target.getAttribute("data-more");
    if (moreDay) {
      openPopover(target);
      return;
    }

    var view = target.getAttribute("data-view");
    if (view) {
      if (view !== state.view) {
        state.view = view;
        state.when = "any";
        trackPage("/" + view);
        render();
      }
      return;
    }

    var when = target.getAttribute("data-when");
    if (when) {
      // Tonight and This weekend live in the List view.
      if (when !== state.when || state.view !== "list") {
        if (when === "tonight") trackPage("/tonight");
        else if (when === "weekend") trackPage("/this-weekend");
        else if (state.view !== "list") trackPage("/list");
        state.when = when;
        state.view = "list";
        render();
      }
      return;
    }

    if (target.hasAttribute("data-list-more")) {
      state.listChunks++;
      target.disabled = true;
      target.textContent = "Loading…";
      render(true);
      return;
    }

    var filter = target.getAttribute("data-filter");
    if (filter) {
      // Areas can be combined. All clears them.
      if (filter === "all") {
        state.regions = [];
      } else {
        var at = state.regions.indexOf(filter);
        if (at === -1) state.regions = state.regions.concat(filter);
        else state.regions = state.regions.filter(function (id) { return id !== filter; });
      }
      saveRegions(state.regions);
      state.linkedId = null; // picking areas again hides a shared event outside them
      render();
      return;
    }

    var day = target.getAttribute("data-day");
    if (day) {
      if (state.view !== "week") trackPage("/week");
      state.view = "week";
      state.weekStart = mondayOf(day);
      state.scrollTo = day;
      render();
      return;
    }

    if (target === els.prev || target === els.next) {
      var step = target === els.prev ? -1 : 1;
      if (state.view === "week") {
        state.weekStart = addDays(state.weekStart, 7 * step);
      } else {
        var d = toDate(state.month);
        d.setUTCMonth(d.getUTCMonth() + step);
        state.month = toYmd(d);
      }
      render();
    }
  });

  // Opening a shared link while the page is already open.
  window.addEventListener("hashchange", function () {
    var next = readLink();
    if (!next) return;
    state.view = "week";
    state.when = "any";
    state.weekStart = mondayOf(next.day);
    state.scrollTo = next.day;
    state.openEvent = next.id;
    state.linkedId = next.id;
    render();
  });

  root.hidden = false;
  render();

  // ==== Highlights (sections are hidden in index.html for now) ============

  // Dates are "YYYY-MM-DD". Parse as a local calendar date (no time zone shift).
  function parseDate(value) {
    var parts = String(value).split("-");
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function formatDate(entry, options) {
    var start = parseDate(entry.date);
    var text = start.toLocaleDateString("en-US", options);
    if (entry.endDate) {
      var end = parseDate(entry.endDate);
      text += " – " + end.toLocaleDateString("en-US", options);
    }
    return text;
  }

  function startOfToday() {
    var now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  // Entries for a tag, upcoming only (past events drop off automatically),
  // sorted soonest first.
  function entriesFor(tag) {
    var all = Array.isArray(window.HIGHLIGHTS) ? window.HIGHLIGHTS : [];
    var todayStart = startOfToday();
    return all
      .filter(function (e) {
        if (!e || e.tag !== tag || !e.date) return false;
        var last = parseDate(e.endDate || e.date);
        return last >= todayStart;
      })
      .sort(function (a, b) {
        return parseDate(a.date) - parseDate(b.date);
      });
  }

  function renderQuarter() {
    var container = document.getElementById("quarter-list");
    if (!container) return;
    var items = entriesFor("quarter");
    container.textContent = "";

    if (!items.length) {
      container.appendChild(el("p", "empty", "Nothing announced yet. Check back soon."));
      return;
    }

    items.forEach(function (e) {
      var card = el("article", "card");
      card.appendChild(
        el("span", "card-date", formatDate(e, { weekday: "short", month: "short", day: "numeric" }))
      );
      card.appendChild(el("h3", "card-name", e.name));
      if (e.city) card.appendChild(el("p", "card-city", e.city));
      if (e.note) card.appendChild(el("p", "card-note", e.note));
      container.appendChild(card);
    });
  }

  function renderYear() {
    var list = document.getElementById("year-list");
    if (!list) return;
    var items = entriesFor("year");
    list.textContent = "";

    if (!items.length) {
      list.appendChild(el("li", "empty", "No dates saved yet."));
      return;
    }

    items.forEach(function (e) {
      var li = el("li");
      li.appendChild(el("span", "list-date", formatDate(e, { month: "short", day: "numeric" })));
      var info = el("span");
      info.appendChild(el("strong", null, e.name));
      if (e.city) info.appendChild(el("span", "list-city", e.city));
      li.appendChild(info);
      list.appendChild(li);
    });
  }

  renderQuarter();
  renderYear();
})();
