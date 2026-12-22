# SkateKW

Every drop-in skate in Kitchener, Waterloo, Cambridge and Brantford, on one page. Live at https://skatekw.com.

- `index.html` is the whole site (plain HTML, CSS and JavaScript, no build step).
- `scraper/scrape.mjs` reads each City's official skating calendar and writes `data/live.json`. Run it with `node scraper/scrape.mjs` (Node 18+, no dependencies).
- `.github/workflows/update-schedules.yml` runs the scraper every 30 minutes and redeploys the site on GitHub Pages.

## Data sources

| City | Source | What's live |
| --- | --- | --- |
| Kitchener | Active Kitchener (ActiveNet) skating calendar and activity search | Times, cancellations, spots left on bookable skates |
| Waterloo | ActiveWaterloo (ActiveNet) skate drop-in calendar and activity search | Times, spots left |
| Cambridge | cambridge.ca public skating page (schedule + cancellation tables) | Times and posted cancellations |
| Brantford | Wayne Gretzky Sports Centre calendar (calendar.brantford.ca) | Times, from `data/brant-snapshot.json` when the live read is blocked |
| Brant County | County of Brant skating calendar (events.brant.ca): Burford, Paris (Brant Sports Complex), St. George (Gaukel) | Times, from `data/brant-snapshot.json` when the live read is blocked |

Outdoor rink hours and the neighbourhood rink lists are kept by hand in `index.html`.

SkateKW is unofficial and isn't affiliated with any of these Cities.

## Brantford and County of Brant snapshot

calendar.brantford.ca and events.brant.ca answer HTTP 403 to cloud servers, including GitHub's. The scraper still tries them live every run, and falls back to `data/brant-snapshot.json`, which was read from the same List views in a normal browser. Sessions from the snapshot show "Checked <date>" on the site. Refresh the snapshot whenever those calendars change (new season, holiday schedules).
