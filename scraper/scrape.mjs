// SkateKW live schedule scraper.
// Reads each city's official skating calendar and writes data/live.json.
// Run: node scraper/scrape.mjs  (Node 18+, no dependencies)
// Meant to run every 30 minutes from a scheduled GitHub Action.

import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "live.json");
const DAYS_AHEAD = 21;
const TZ = "America/Toronto";
const AN = "https://anc.ca.apm.activecommunities.com/";
const UA = "SkateKW schedule reader (+https://skatekw.com)";

/* ---------- dates in Toronto time ---------- */
const torontoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()); // YYYY-MM-DD
const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = ymd => new Date(ymd + "T12:00:00Z").getUTCDay();
const TODAY = torontoToday();
const LAST = addDays(TODAY, DAYS_AHEAD);
const inWindow = ymd => ymd >= TODAY && ymd <= LAST;

/* ---------- session typing ---------- */
function classify(title) {
  const t = title.toLowerCase();
  if (/roller|lesson|learn to|power ?skat|camp|figure/.test(t)) return null;
  if (/homeschool/.test(t)) return "Homeschool skate";
  if (/shinny|pick-?up hockey/.test(t)) return "Shinny";
  if (/stick\s*(and|&|n'?)\s*puck/.test(t)) return "Stick and puck";
  if (/parent|tot\b|child skate/.test(t)) return "Parent and child";
  if (/family/.test(t)) return "Family skate";
  if (/50\+|55\+|senior|older adult/.test(t)) return "50+ skate";
  if (/adult/.test(t)) return "Adult skate";
  if (/free|sponsor/.test(t)) return "Free skate";
  if (/noon/.test(t)) return "Noon skate";
  if (/skat/.test(t)) return "Public skate";
  return null;
}

/* ---------- ActiveNet (Kitchener, Waterloo) ---------- */
async function an(org, path, body, page) {
  const headers = { "Content-Type": "application/json;charset=utf-8", "X-Requested-With": "XMLHttpRequest", "User-Agent": UA };
  if (page) headers.page_info = JSON.stringify({ order_by: "", page_number: page, total_records_per_page: 50 });
  const r = await fetch(AN + org + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${org}${path}: HTTP ${r.status}`);
  const j = await r.json();
  if (j.headers?.response_code !== "0000") throw new Error(`${org}${path}: ${j.headers?.response_message}`);
  return j;
}

async function anCalendar(org, calendarId, centerIds) {
  const j = await an(org, "/rest/onlinecalendar/multicenter/events?locale=en-US", {
    calendar_id: calendarId, center_ids: centerIds, display_all: 0, search_start_time: "", search_end_time: "",
    facility_ids: [], activity_category_ids: [], event_type_ids: [], activity_sub_category_ids: [], activity_ids: [],
    start_date: TODAY, end_date: LAST });
  const out = [];
  for (const c of j.body.center_events || []) for (const e of c.events || []) {
    out.push({ center: c.center_name, title: e.title, start: e.start_time.replace(" ", "T").slice(0, 16), end: e.end_time.replace(" ", "T").slice(0, 16),
      facility: e.facilities?.[0]?.facility_name || "", free: !!e.price?.free, price: e.price?.estimate_price || "", url: e.activity_detail_url || "", id: e.event_item_id });
  }
  return out;
}

// Bookable sessions with live spots left.
async function anActivities(org, keyword) {
  const pattern = { skills: [], time_after_str: "", days_of_week: null, activity_select_param: 2, center_ids: [], time_before_str: "", open_spots: null,
    activity_id: null, activity_category_ids: [], date_before: "", min_age: null, date_after: "", activity_type_ids: [], site_ids: [], for_map: false,
    geographic_area_ids: [], season_ids: [], activity_department_ids: [], activity_other_category_ids: [], child_season_ids: [], activity_keyword: keyword,
    instructor_ids: [], max_age: null, custom_price_from: "", custom_price_to: "" };
  const items = [];
  for (let page = 1; page <= 20; page++) {
    const j = await an(org, "/rest/activities/list?locale=en-US", { activity_search_pattern: pattern, activity_transfer_pattern: {} }, page);
    items.push(...(j.body.activity_items || []));
    if (page >= (j.headers.page_info?.total_page || 1)) break;
  }
  return items.map(i => {
    const p = parseAnActivity(i);
    return p && { center: i.location?.label || "", title: i.name, ...p, spots: num(i.openings), capacity: num(i.total_open),
      url: `https://anc.ca.apm.activecommunities.com/${org}/activity/search/detail/${i.id}?onlineSiteId=0`, id: i.id };
  }).filter(Boolean);
}
const num = v => (v === "" || v == null || isNaN(+v)) ? null : +v;
const MONTHS = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12 };
function parseAnActivity(i) {
  // date_range must be one day, like "December 22, 2026". Season ranges ("Jan 5, 2027 to Mar 23, 2027") carry
  // season-wide spot counts, so they are skipped; the drop-in calendar already lists those sessions.
  // time_range like "11:00 AM - 1:50 PM" or "Noon - 12:50 PM"
  const dm = /^([A-Za-z]+)\s+(\d+),\s*(\d{4})$/.exec((i.date_range || "").trim());
  const tm = /^(.+?)\s*-\s*(.+)$/.exec((i.time_range || "").trim());
  if (!dm || !tm) return null; // multi-day courses are skipped
  const ymd = `${dm[3]}-${String(MONTHS[dm[1].slice(0, 3).toLowerCase()]).padStart(2, "0")}-${dm[2].padStart(2, "0")}`;
  const s = to24(tm[1]), e = to24(tm[2]);
  if (!s || !e) return null;
  return { start: `${ymd}T${s}`, end: `${ymd}T${e}` };
}
function to24(t) {
  t = t.trim().toLowerCase();
  if (t === "noon") return "12:00"; if (t === "midnight") return "24:00";
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/.exec(t);
  if (!m) return null;
  let h = +m[1]; const mm = m[2] || "00";
  if (m[3]?.startsWith("p") && h < 12) h += 12;
  if (m[3]?.startsWith("a") && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${mm}`;
}

/* ---------- Cambridge (published schedule tables) ---------- */
const ent = s => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d));
const strip = s => ent(s).replace(/<br\s*\/?>/gi, " | ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, " ").trim();
const DOWS = { sun:0, mon:1, tue:2, tues:2, wed:3, thu:4, thur:4, thurs:4, fri:5, sat:6 };

function parseDays(s) { // "Mon - Fri", "Mon/ Wed/ Fri", "Sat"
  s = s.toLowerCase().replace(/\s/g, "");
  const r = /^([a-z]+)-([a-z]+)$/.exec(s);
  if (r && DOWS[r[1]] != null && DOWS[r[2]] != null) { const out = []; for (let d = DOWS[r[1]]; ; d = (d + 1) % 7) { out.push(d); if (d === DOWS[r[2]]) break; } return out; }
  return s.split(/[\/,&]/).map(x => DOWS[x]).filter(x => x != null);
}
function parseTimeRange(s) { // "4:30 - 6 p.m.", "10:30 a.m.- noon", "12 - 2 p.m.", "11 a.m. - noon"
  const [a, b] = s.split(/\s*-\s*/).map(x => x.trim());
  if (!a || !b) return null;
  const e = to24(b); if (!e) return null;
  let st = to24(a);
  if (!/[ap]\.?m|noon/i.test(a)) { // start inherits end's half of day, unless that puts it after the end
    const ap = /a\.?m/i.test(b) ? "am" : "pm";
    st = to24(a + " " + ap);
    if (st > e) st = to24(a + " am");
  }
  return st && [st, e];
}
function mkDate(mon, day, year) { return `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`; }
function seasonYears(label) { // "2026-2027 Fall/ Winter" -> [2026,2027]; "2026 Spring/ Summer" -> [2026,2026]
  const m = /(\d{4})\s*-\s*(\d{4})/.exec(label); if (m) return [+m[1], +m[2]];
  const y = /(\d{4})/.exec(label); return y ? [+y[1], +y[1]] : null;
}
function dateIn(mdText, years) { // "Sep 2" -> ymd, Sep-Dec in first year, Jan-Aug in second
  const m = /([A-Za-z]+)\.?\s+(\d{1,2})/.exec(mdText); if (!m) return null;
  const mon = MONTHS[m[1].slice(0, 4).toLowerCase()] || MONTHS[m[1].slice(0, 3).toLowerCase()]; if (!mon) return null;
  return mkDate(mon, +m[2], mon >= 9 ? years[0] : years[1]);
}

async function cambridge() {
  const url = "https://www.cambridge.ca/recreation-culture/sports/public-skating/";
  const html = await (await fetch(url, { headers: { "User-Agent": UA } })).text();
  const out = [];
  const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/gi)];
  for (const m of tables) {
    const before = strip(html.slice(Math.max(0, m.index - 4000), m.index).replace(/<\/(p|h\d|div|li|strong|span|button)>/gi, "\n")).split(/\s*\|\s*/).join(" ");
    const lines = html.slice(0, m.index).replace(/<\/(p|h\d|div|li|strong|button|td|tr)>/gi, "\n").replace(/<[^>]+>/g, " ").split("\n").map(l => ent(l).replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
    const season = [...lines].reverse().find(l => /\d{4}.*(fall|winter|spring|summer)/i.test(l) && l.length < 60);
    const heading = [...lines].reverse().find(l => l.length < 50 && /(skate|shinny|puck|ticket ice)/i.test(l) && !/rental/i.test(l));
    const priceLine = [...lines].reverse().slice(0, 6).find(l => /^\$\d/.test(l));
    const years = season && seasonYears(season);
    if (!heading || !years) continue;
    const type = /^free/i.test(heading) ? "Free skate" : classify(heading);
    if (!type) continue;
    const rows = [...m[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(r => [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => strip(c[1])));
    const head = rows.shift()?.map(h => h.toLowerCase()) || [];
    const col = n => head.findIndex(h => h.startsWith(n));
    const iDate = col("date"), iCan = col("cancel"), iDay = col("day"), iTime = col("time"), iArena = Math.max(col("arena"), col("location"));
    for (const r of rows) {
      const tr = parseTimeRange(r[iTime] || ""); if (!tr) continue;
      const arena = r[iArena] || "";
      const price = type === "Free skate" ? "Free" : (priceLine || "").replace(/\s+/g, " ").replace(/\/ /g, "/").split(",")[0].replace(/\.$/, "");
      const reg = /shinny|puck|ticket/i.test(heading) ? { register: true, note: /shinny/i.test(heading) ? "Book on PickupHub" : "Register on CORAL" } : {};
      if (iCan < 0) { // one-off dates (free skates)
        const d = dateIn(r[iDate], years); if (d && inWindow(d)) out.push({ center: arena, title: heading, start: `${d}T${tr[0]}`, end: `${d}T${tr[1]}`, price, url });
        continue;
      }
      const [fromT, toT] = (r[iDate] || "").split(/\s*-\s*/);
      const from = dateIn(fromT || "", years), to = dateIn(toT || "", years); if (!from || !to) continue;
      const days = parseDays(r[iDay] || "");
      const cancelled = new Set();
      for (const c of (r[iCan] || "").matchAll(/([A-Za-z]{3,5})\.?\s+(\d{1,2})/g)) { if (DOWS[c[1].toLowerCase()] != null && !/^\w+\s+\d/.test(c[0]) ) continue; const d = dateIn(c[0], years); if (d) cancelled.add(d); }
      for (let d = TODAY; d <= LAST; d = addDays(d, 1)) {
        if (d < from || d > to || !days.includes(dow(d))) continue;
        out.push({ center: arena, title: heading, start: `${d}T${tr[0]}`, end: `${d}T${tr[1]}`, price, url, cancelled: cancelled.has(d), ...reg });
      }
    }
  }
  return out;
}

/* ---------- eSolutions calendars (Brantford's Gretzky Centre, County of Brant) ---------- */
// Both list views embed the printable list as a JSON string passed to frameDoc.write(...).
const mmdd = ymd => `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}/${ymd.slice(0, 4)}`;
async function esCalendar(base, query) {
  const url = `${base}/List?StartDate=${encodeURIComponent(mmdd(TODAY))}&EndDate=${encodeURIComponent(mmdd(LAST))}${query || ""}`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; SkateKW/1.0; +https://skatekw.com)", Accept: "text/html" } });
  if (!r.ok) throw new Error(`${base}: HTTP ${r.status}`);
  const page = await r.text();
  const m = /frameDoc\.write\(("(?:[^"\\]|\\.)*")\);/.exec(page);
  if (!m) throw new Error(`${base}: list not found`);
  const html = JSON.parse(m[1]);
  const out = [];
  let year = TODAY.slice(0, 4);
  for (const part of html.split(/<tr/i)) {
    const h2 = /<h2>[^<]*?(\d{4})<\/h2>/i.exec(part); if (h2) { year = h2[1]; continue; }
    const title = /class="event-title">([\s\S]*?)<\/h3>/i.exec(part); if (!title) continue;
    const when = /Date and Time:\s*<\/span>\s*([^<]+)/i.exec(part); if (!when) continue;
    const addr = /id="p_Address">[\s\S]*?<\/span>\s*([^<]+)/i.exec(part);
    const w = /([A-Za-z]+)\s+(\d{1,2})\s+(.+?)\s+-\s+(.+)$/.exec(when[1].replace(/\s+/g, " ").trim().replace(/^[A-Za-z]+,\s*/, ""));
    if (!w) continue;
    const d = mkDate(MONTHS[w[1].slice(0, 3).toLowerCase()], +w[2], year);
    const st = to24(w[3]), en = to24(w[4]); if (!st || !en) continue;
    out.push({ center: strip(addr ? addr[1] : ""), title: strip(title[1]), start: `${d}T${st}`, end: `${d}T${en}`, url: `${base}/List?StartDate=${mmdd(d)}&EndDate=${mmdd(d)}` });
  }
  return out;
}
const BRANT_PRICES = { "Adult skate": "$3.00", "Public skate": "$3.25–$4.75", "Parent and child": "Free" };
const WGSC_PRICES = { "Public skate": "$4.61", "Adult skate": "$1.13", "Parent and child": "$1.13", "Stick and puck": "$2.25", "Shinny": "$7.89" };

/* ---------- rink matching ---------- */
const RINK_MATCH = [
  [/activa/i, "activa"], [/kmac|kiwanis|kinsmen|dom cardillo|\baud\b/i, "aud"], [/mclaren/i, "mclaren"], [/grand river arena/i, "grandriver"],
  [/^lions arena/i, "lions"], [/sportsworld/i, "sportsworld"],
  [/rim park/i, "rim"], [/mccormick/i, "amcc"], [/wmrc|memorial rec/i, "wmrc"],
  [/254 north park/i, "wgsc"], [/14 potter|burford/i, "burford"], [/944 powerline|brant sports complex/i, "bsc"], [/gaukel/i, "gaukel"],
  [/galt/i, "galt"], [/preston/i, "preston"], [/hespeler/i, "hespeler"], [/dickson/i, "dickson"], [/duncan/i, "duncan"],
];
const rinkId = name => (RINK_MATCH.find(([re]) => re.test(name)) || [])[1] || null;

/* ---------- main ---------- */
const sources = [];
const sessions = [];
const key = s => `${s.rink}|${s.start}`;

async function source(city, name, fn) {
  try { const n = await fn(); sources.push({ city, name, ok: true, count: n }); }
  catch (e) { sources.push({ city, name, ok: false, error: String(e.message || e) }); console.error(city, name, e); }
}
function add(city, list, extra = {}) {
  let n = 0;
  for (const s of list) {
    if (!inWindow(s.start.slice(0, 10))) continue;
    let type = s.type || classify(s.title); if (!type) continue;
    if (/beginner/i.test(s.title)) type = "Beginner skate";
    const rink = rinkId(s.center) || rinkId(s.facility || ""); if (!rink) continue;
    const pad = (s.facility || "").replace(/^.*? - /, "").replace(s.center, "").trim();
    const item = { city, rink, type, title: s.title.replace(/\s+/g, " ").trim(), start: s.start, end: s.end, price: s.free ? "Free" : (s.price || ""),
      pad: pad || undefined, note: s.note, register: s.register || undefined, spots: s.spots ?? undefined, capacity: s.capacity ?? undefined, cancelled: s.cancelled || undefined, url: s.url, ...extra };
    if (/come on in/i.test(item.price)) item.price = "Drop in";
    if (!item.price && type === "Free skate") item.price = "Free";
    const k = key(item), have = sessions.find(x => key(x) === k);
    if (have) { // merge live spots into the calendar entry
      if (item.spots != null) { have.spots = item.spots; have.capacity = item.capacity; have.url = have.url || item.url; }
      continue;
    }
    sessions.push(item); n++;
  }
  return n;
}

await source("Kitchener", "Skating calendar", async () => add("Kitchener", await anCalendar("activekitchener", 3, [2, 21, 34, 52, 57, 76])));
await source("Kitchener", "Bookable skates", async () => add("Kitchener", await anActivities("activekitchener", "skating"), { register: true }));
await source("Waterloo", "Skate drop-in calendar", async () => add("Waterloo", await anCalendar("activewaterloo", 6, Array.from({ length: 150 }, (_, i) => i + 1))));
await source("Kitchener", "Stick and puck", async () => add("Kitchener", await anActivities("activekitchener", "stick"), { register: true }));
await source("Waterloo", "Bookable skates", async () => add("Waterloo", await anActivities("activewaterloo", "skate"), { register: true }));
await source("Waterloo", "Stick and puck", async () => add("Waterloo", await anActivities("activewaterloo", "stick"), { register: true }));
await source("Cambridge", "Public skating page", async () => add("Cambridge", await cambridge()));
// Brantford's calendars refuse requests from cloud servers (HTTP 403), so when the live read fails
// we fall back to data/brant-snapshot.json, which is read from the same calendars in a normal browser.
const SNAP = JSON.parse(readFileSync(join(dirname(OUT), "brant-snapshot.json"), "utf8"));
const wgscPrice = e => ({ ...e, price: WGSC_PRICES[classify(e.title)] || "" });
const countyPrice = e => ({ ...e, price: /holiday/i.test(e.title) ? "See County page" : (BRANT_PRICES[/beginner/i.test(e.title) ? "Public skate" : classify(e.title)] || "") });
async function brantSource(city, name, live, snap, price) {
  try { const n = add(city, (await live()).map(price)); sources.push({ city, name, ok: true, count: n }); }
  catch (e) {
    const n = add(city, snap.sessions.map(x => ({ ...x, url: snap.source })).map(price), { snapshot: SNAP.checked });
    sources.push({ city, name, ok: true, count: n, snapshot: SNAP.checked, liveError: String(e.message || e) });
  }
}
await brantSource("Brantford", "Wayne Gretzky Sports Centre calendar",
  () => esCalendar("https://calendar.brantford.ca/waynegretzkysportscentre", "&Skating%20Schedules=on&Skating%20Schedules=Adult%20Skate&Skating%20Schedules=Parent%20and%20Child%20Skate&Skating%20Schedules=Public%20Skate&Skating%20Schedules=Stick%20n%20Puck"),
  SNAP.wgsc, wgscPrice);
await brantSource("Brant County", "County of Brant skating calendar", () => esCalendar("https://events.brant.ca/skating", ""), SNAP.county, countyPrice);

sessions.sort((a, b) => a.start.localeCompare(b.start) || a.rink.localeCompare(b.rink));
for (const s of sessions) for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
const out = { updated: new Date().toISOString(), from: TODAY, to: LAST, sources, sessions };
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(out, null, 0).replace(/\},\{/g, "},\n{"));
console.log(`Wrote ${sessions.length} sessions to ${OUT}`);
for (const s of sources) console.log(` ${s.ok ? "ok " : "ERR"} ${s.city} / ${s.name}: ${s.ok ? s.count : s.error}`);
if (sources.every(s => !s.ok)) process.exit(1);
