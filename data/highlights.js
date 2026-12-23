/*
 * Featured spots and Hans's Picks.
 *
 * Both sections stay hidden on the site until they have at least one
 * entry that's showing today, so leaving these lists empty is fine.
 *
 * FEATURED: paid spots. Shown in a strip ABOVE the calendar, labelled
 * "Sponsored", only between showFrom and showUntil (the dates they paid for).
 *   name       "Event name"            (required)
 *   when       "Mondays, 8 pm"         (optional) shown under the name
 *   city       "Burbank"               (optional)
 *   note       "Short line"            (optional)
 *   link       "https://..."           (optional) where a tap goes
 *   showFrom   "YYYY-MM-DD"            (required) first day it shows
 *   showUntil  "YYYY-MM-DD"            (required) last day it shows
 *
 * PICKS: Hans's own picks, never paid. Shown UNDER the calendar,
 * soonest first; each one drops off by itself once it's over.
 *   date       "YYYY-MM-DD"            (required) the night, or first day
 *   endDate    "YYYY-MM-DD"            (optional) last day, for weekends
 *   name       "Event name"            (required)
 *   city       "City"                  (optional)
 *   note       "Why I'd go"            (optional)
 *   link       "https://..."           (optional)
 *
 * Example entries are below, commented out. Copy one above the comment,
 * fill it in, and remove the // at the start of each line.
 */
window.FEATURED = [
  // {
  //   name: "Westie Pit",
  //   when: "Mondays, 8 pm",
  //   city: "Burbank",
  //   note: "Lesson at 8, social till late.",
  //   link: "https://instagram.com/",
  //   showFrom: "2027-01-04",
  //   showUntil: "2027-01-31"
  // },
];

window.PICKS = [
  // {
  //   date: "2027-01-16",
  //   name: "Holiday Leftovers Social",
  //   city: "Orange County",
  //   note: "Best floor in OC and a great DJ lineup."
  // },
];
