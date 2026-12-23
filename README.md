# SoCal WCS Calendar

A public calendar of weekly West Coast Swing classes and socials across
Southern California. It's built for phones, since most visitors arrive from an
Instagram bio link.

**Live site:** https://socalwcscalendar.com (Cloudflare Workers)

The old address, https://socal-wcs-calendar.vercel.app, redirects there through
`vercel.json`. Its `/api/feed` still answers directly so existing subscriptions
keep updating, so keep the Vercel project and its key.

## How it works

Plain HTML, CSS, and JavaScript with no framework and no build step, plus one
Vercel serverless function for the event data.

| File                 | What it does                                                 |
| -------------------- | ------------------------------------------------------------ |
| `index.html`         | Page structure: header, buttons, calendar, highlights        |
| `subscribe.html`     | Counts "Add to my Google Calendar" taps, then opens Google   |
| `subscribe-apple.html` | Counts "Add to my Apple Calendar" taps, then opens Apple Calendar |
| `styles.css`         | Mobile-first styles with automatic light/dark mode           |
| `script.js`          | Day, week and month views, filters, sharing, highlights      |
| `api/events.js`      | Serverless function that reads Google Calendar               |
| `api/feed.js`        | Subscribable .ics feed of only the areas a visitor picked    |
| `data/highlights.js` | Hand-edited list of upcoming highlights                      |

### Data flow

```
Google Calendar  ->  /api/events (Vercel function)  ->  script.js  ->  page
```

1. Events live in a public Google Calendar. Add or edit them there and the
   site picks them up. You don't need to touch the code.
2. `script.js` asks `/api/events?start=YYYY-MM-DD&end=YYYY-MM-DD` for the week
   or month on screen (dates are inclusive, in Los Angeles time).
3. `api/events.js` calls the Google Calendar API v3 with the server-side
   `socalwcscalendar`, expands recurring events, and returns trimmed JSON. The
   key never reaches the browser.
4. Vercel's CDN caches each response for 5 minutes and can serve a stale copy
   for 10 more while it refreshes, so calendar edits show up within about
   5 to 15 minutes.

If the API fails, the page shows a link to the public Google Calendar instead.

### Event format in Google Calendar

- **Title:** `Event name | City`. The part after ` | ` is shown as the city.
- **Location:** the full address. The text before the first comma is shown as
  the venue, and the whole address is used for the Directions link.
- **Description:** an optional first line as a note, then labeled lines:

```
Great weekly social with a live DJ!
Classes: 7:00 Beginner; 8:00 Intermediate
Social: 8:30 – 11:30
Teaching: Jane & John      (or "Hosting:")
DJ: Mike
Info: https://example.com
Tags: Valley, Weekly, Beginner Friendly
```

`Class:` works like `Classes:`. Separate multiple class times with `;`.
`Source:` and `Locked:` lines are for your own notes. They're never sent to
the browser.

**Tags** drive filtering and colors:

| Tag                                | Effect                               |
| ---------------------------------- | ------------------------------------ |
| `LA`, `Valley`, `OC`, `SD`, `Oceanside` | Area filter chips               |
| `Convention` or `Conventions`      | US or International Conventions chip (hidden until turned on), orange, pill |
| `Online`                           | Online chip only (hidden from "All") |
| `Spotlight`, `Special Night`       | Purple, pill                         |
| `Workshop`                         | Green                                |
| `Beginner Friendly`                | Pill                                 |
| `Weekly` (or no type tag)          | Blue                                 |

Tags aren't case sensitive.

Conventions are sorted into US or International by the country at the end of
the location ("Paris, France"). No country counts as US. To override it, add
a `US Convention` or `International Convention` tag next to `Convention`.

### Views

- **Day** (default under 768px wide): one day at a time, starting today. The
  arrows move a day back or forward. Tap a card for the note, class times,
  Directions, Info, and Add to Google Calendar.
- **Week**: Monday to Sunday, grouped by day, with the same cards.
- **Month** (default on desktop): a Google Calendar style grid, Sunday to
  Saturday. Multi-day events are one bar per week row; other events are a
  colored dot, short start time, and title.
  Phones show dots only. Clicking a day, a bar, or "+N more" opens a quick
  view of that day: each dance with its city and times, plus "Show this day"
  to open it in Day view.

The selected filter chips are remembered in `localStorage`.

### Subscribing to only some areas

The Add to my Google / Apple Calendar buttons follow the chips. They subscribe
to `/api/feed`, an .ics feed built from the Google Calendar (last 30 days
through the next year). **All** uses `?areas=all`; LA and OC use
`?areas=la,oc`, and that calendar is named "SoCal WCS Calendar (LA, OC)".

Conventions are opt-in, on the page and in the feed. They show only when a
convention chip is on, and they add to the areas showing: All plus US
Conventions is `?areas=all,usconvention`. Anyone subscribed directly to the
public Google Calendar still gets everything on it.

Calendar apps poll feeds on their own schedule, so edits reach
subscribers more slowly than the site: Google can take up to about a day,
Apple follows its refresh setting.

**Highlights** ("Coming up this quarter" and "Save the dates") come from
`data/highlights.js`. Both sections are currently hidden with the `hidden`
attribute in `index.html`. Remove it to show them again.

### Tap counts and the stats page

https://socalwcscalendar.com/stats shows how often people tap the subscribe
buttons and each event (open, Directions, Info, Add to Google Calendar,
Share). `src/stats.js` keeps daily tallies in a Cloudflare Durable Object, on
the free plan, and stores nothing about who tapped. Vercel doesn't have this.

The page needs a password: the Cloudflare secret `statspassword`. Leave the
username blank or type anything. To change the password, change the secret.

### Events sent in by organizers

`/add-event` (`add-event.html`) is a form for organizers. Each submission is
emailed to Hans (`src/submissions.js`) and not stored anywhere on the site, so
the email is the only copy. Nothing goes on the calendar by itself.

The email needs three things in Cloudflare: socalwcscalendar.com onboarded for
Email Sending, the receiving address verified under Destination Addresses, and
that address saved as the Worker secret `notifyemail`. Without them the form
tells the organizer it didn't send and points them to Instagram.

## Google API key setup

1. In the [Google Cloud Console](https://console.cloud.google.com/), create
   or pick a project.
2. Enable the **Google Calendar API** (APIs & Services → Library).
3. Create an API key (APIs & Services → Credentials → Create credentials →
   API key).
4. Restrict the key: under **API restrictions**, allow only the Google
   Calendar API. Leave application restrictions at **None**, because the key
   is used from Vercel's servers, not a browser.
5. In Vercel, open the project → Settings → Environment Variables and add
   `socalwcscalendar` (case-sensitive) with the key as its value, for Production (and Preview if you use preview deploys).
6. Redeploy so the function picks up the variable.

The calendar itself must stay public ("Make available to public" in Google
Calendar's sharing settings), since an API key can only read public
calendars.

## Updating highlights

Open `data/highlights.js` and edit the `window.HIGHLIGHTS` array. Each entry
looks like this:

```js
{
  date: "2027-02-12",        // required, YYYY-MM-DD
  endDate: "2027-02-15",     // optional, for multi-day events
  name: "Winter Convention", // required
  city: "Orange County",     // optional
  note: "Early bird ends Jan 1", // optional, shown on quarter cards only
  tag: "quarter"             // "quarter" or "year"
}
```

- `tag: "quarter"` shows the entry as a card under **Coming up this quarter**.
- `tag: "year"` shows the entry in the **Save the dates** list.
- Order doesn't matter. Entries are sorted by date.
- Events disappear on their own once their last day has passed, so old entries
  can stay in the file until you get around to cleaning up.
- Keep the commas between entries. A missing comma breaks the file, and both
  sections will show their "nothing yet" message.

Commit and push the change. Vercel redeploys automatically.

## Running locally

The calendar needs the API function, so opening `index.html` directly shows
the error message. Use the [Vercel CLI](https://vercel.com/docs/cli):

```sh
npm i -g vercel
vercel link            # once, connects the folder to the Vercel project
vercel env pull        # writes socalwcscalendar to .env.local (git-ignored)
vercel dev
```

Then open http://localhost:3000.

## Deploying

The site is hosted on Vercel and deploys from the GitHub repo's `main`
branch. There's no build command, and the output directory is the repo root.
Vercel picks up `api/events.js` as a serverless function automatically.
`socalwcscalendar` must be set in the project's environment variables (see
above).
