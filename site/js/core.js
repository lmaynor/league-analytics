/* Shared state, helpers, router and sortable tables. Each tab registers itself in TABS. */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

const S = { meta: null, live: null, history: null, seasons: {}, tab: "matchups", sub: {}, season: null, sort: "sweat", week: null, open: new Set() };
const PCT = new Set([19, 20]);
const fmt = (v, id) => (v == null ? "–" : PCT.has(id) ? v.toFixed(3).replace(/^0/, "") : Math.round(v).toString());
const pct = (p, fine = false) => {
  if (p == null) return "–";
  if (fine) {
    if (p >= 0.995) return "100%";
    if (p < 0.005) return p > 0 ? "<1%" : "0%";
    if (p < 0.1) return `${(p * 100).toFixed(1)}%`;
  }
  return `${Math.round(p * 100)}%`;
};
const fmtRec = (r) => `${r[0]}-${r[1]}${r[2] ? `-${r[2]}` : ""}`;
const gradeClass = (grade) => (grade ? `grade-${grade.charAt(0).toLowerCase()}` : "grade-c");
const weekDone = (w) => !!w && w.matchups.length > 0 && w.matchups.every((m) => (m.hw + m.aw + (m.t || 0)) >= 9);
const weekName = (w, d, L) => `Week ${w.mp}${w.matchups[0]?.tier?.startsWith("WINNERS") ? " (Playoffs)" : ""}${w.mp === d.current_mp ? (L?.active && L.mp === w.mp ? " (Live)" : weekDone(w) ? " (Final)" : "") : ""}`;
const j = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);

const TABS = {};

/* Light/dark: the head script sets data-theme before paint; this flips it and remembers the choice. */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  store.set("theme", t);
  const m = document.getElementById("theme-color");
  if (m) m.content = t === "dark" ? "#13161f" : "#f8fafd";
  const b = document.getElementById("theme");
  if (b) b.setAttribute("aria-label", t === "dark" ? "Switch to light mode" : "Switch to dark mode");
}

/* Light haptic tick on touch devices. Android vibrates; iOS Safari has no vibrate API, but toggling a
   hidden switch checkbox from a tap gives the system tick (iOS 17.4+). Off when reduced motion is set. */
const canTick = matchMedia("(pointer: coarse)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches;
function haptic() {
  if (!canTick) return;
  if (navigator.vibrate) { navigator.vibrate(8); return; }
  let hx = document.getElementById("hx");
  if (!hx) {
    hx = document.createElement("label");
    hx.id = "hx"; hx.setAttribute("aria-hidden", "true");
    hx.style.cssText = "position:fixed;left:-99px;top:-99px;opacity:0;pointer-events:none";
    hx.innerHTML = '<input type="checkbox" switch tabindex="-1">';
    document.body.appendChild(hx);
  }
  hx.click();
}
const NO_SEASON = ["matchups", "history"];

/* a tab can have several views (Matchups: Scoreboard | Recap). Each view renders into #panel. */
const panel = () => $("#panel") || $("#view");
const subTab = (tab, fallback) => S.sub[tab] || store.get("sub-" + tab, fallback);
/* a trade inside the last day, by the data's own clock (live asof vs the newest trade
   stamped into meta at build time), dots the Matchups tab and the Trades sub-tab */
const tradeNews = () => {
  const last = S.meta && S.meta.last_trade_ms, asof = S.live && S.live.asof_ms;
  return !!(last && asof && asof - last <= 24 * 3600 * 1000);
};
function subnav(tab, items) {
  const cur = subTab(tab, items[0][0]);
  return `<div class="toolbar"><div class="seg">${items.map(([k, l]) => `<button class="${k === cur ? "on" : ""}${tab === "matchups" && k === "trades" && tradeNews() ? " has-news" : ""}" aria-pressed="${k === cur}" onclick="setSub('${tab}','${k}')">${l}</button>`).join("")}</div></div><div id="panel"></div>`;
}
window.setSub = (tab, sub) => { S.sub[tab] = sub; store.set("sub-" + tab, sub); location.hash = tab + "/" + sub; render(); };

async function loadSeason(bust) {
  if (!S.seasons[S.season] || bust) S.seasons[S.season] = await j(`data/season_${S.season}.json${bust ? "?t=" + Date.now() : ""}`);
}
const D = () => S.seasons[S.season];

/* Lazy data: boot.json carries the first screen (meta, live, current season, and the
   current week's slices of cheerios, swaps and race). Everything else loads on idle
   after first paint, or on demand when a tab needs it. */
const LAZY = { history: "history.json", records: "records.json", supers: "superlatives.json", lineup: "lineup.json", collapse: "collapse.json", rosters: "rosters.json", trades: "trades.json" };
const lazyDone = {};
function loadLazy(key, bust) {
  if (lazyDone[key] && !bust) return lazyDone[key];
  const p = j(`data/${LAZY[key]}${bust ? "?t=" + Date.now() : ""}`).then((v) => { if (v != null) S[key] = v; return v; });
  lazyDone[key] = p;
  return p;
}
const cheeriosDone = {};
function loadCheerios(year, bust) {
  year = String(year);
  if (cheeriosDone[year] && !bust) return cheeriosDone[year];
  const p = j(`data/cheerios_${year}.json${bust ? "?t=" + Date.now() : ""}`).then((v) => {
    if (v) { S.cheerios = S.cheerios || { seasons: {} }; S.cheerios.seasons[year] = v; }
    return v;
  });
  cheeriosDone[year] = p;
  return p;
}
let swapsFull = false, raceFull = false;
async function loadFullSwaps(bust) {
  if (swapsFull && !bust) return;
  const v = await j(`data/swaps.json${bust ? "?t=" + Date.now() : ""}`);
  if (v) { S.swaps = v; swapsFull = true; }
}
async function loadFullRace(bust) {
  if (raceFull && !bust) return;
  const v = await j(`data/race.json${bust ? "?t=" + Date.now() : ""}`);
  if (v) { S.race = v; raceFull = true; }
}

/* what a tab needs beyond the boot payload before it can render in full */
async function ensureTab(tab) {
  if (tab === "season") {
    await loadSeason();
    if (String(S.season) !== String(S.meta.current)) await loadFullRace();
  } else if (tab === "matchups") {
    if (subTab("matchups", "scoreboard") === "trades") await Promise.all([loadLazy("trades"), loadLazy("rosters")]);
  } else if (tab === "teams") {
    const sub = subTab("teams", "categories");
    if (sub === "cheerios") await loadCheerios(S.season || S.meta.current);
    else await loadSeason();
  } else if (tab === "history") {
    await Promise.all([loadLazy("history"), loadLazy("records"), loadLazy("supers")]);
  }
}

function go(tab, opts = {}) {
  S.tab = tab;
  const sub = S.sub[tab] || store.get("sub-" + tab);
  location.hash = sub ? tab + "/" + sub : tab;
  document.querySelectorAll("#tabs button, #tabbar button").forEach((b) => { b.classList.toggle("on", b.dataset.tab === tab); b.setAttribute("aria-pressed", b.dataset.tab === tab ? "true" : "false"); });
  if (!opts.keepScroll) window.scrollTo(0, 0);
  $("#season-select").parentElement.style.display = NO_SEASON.includes(tab) ? "none" : "";
  return ensureTab(tab).then(() => { if (S.tab === tab) render(); });
}
function render() { (TABS[S.tab] || TABS.matchups || TABS.scoreboard)(); markSortable($("#view"), ["Finish by Season"]); }


/* click a header on any table.sortable to sort by that column */
$("#view").addEventListener("click", (e) => sortBy(e.target.closest("table.sortable th")));
$("#view").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { const th = e.target.closest("table.sortable th"); if (th) { e.preventDefault(); sortBy(th); } } });
function sortBy(th) {
  if (!th || th.hasAttribute("data-nosort") || !th.classList.contains("sth")) return;
  const table = th.closest("table"), idx = [...th.parentElement.children].indexOf(th);
  const tbody = table.tBodies[0];
  const headerRow = th.parentElement;
  const body = tbody ? [...tbody.rows].filter((r) => r !== headerRow && !r.classList.contains("nosort")) : [];
  if (!body.length) return;
  const val = (r) => { const c = r.children[idx]; const raw = c.dataset.v ?? (c.querySelector("b")?.textContent || c.textContent).trim();
    const n = parseFloat(String(raw).replace("−", "-").replace(/[^0-9.+-]/g, "")); return /^[\s+−-]?\.?\d/.test(String(raw)) && !isNaN(n) ? n : String(raw).toLowerCase(); };
  const text = typeof val(body[0]) === "string";
  const dir = th.dataset.dir === "desc" ? "asc" : th.dataset.dir === "asc" ? "desc" : (text ? "asc" : "desc");
  table.querySelectorAll("th").forEach((h) => { delete h.dataset.dir; h.removeAttribute("aria-sort"); });
  th.dataset.dir = dir; th.setAttribute("aria-sort", dir === "asc" ? "ascending" : "descending");
  body.sort((a, b) => { const x = val(a), y = val(b); const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)); return dir === "asc" ? r : -r; });
  const parent = body[0].parentElement; body.forEach((r) => parent.insertBefore(r, parent.querySelector("tr.nosort") || null));
}
function markSortable(root, skip = ["Finish by Season"]) {
  root.querySelectorAll("table.sortable").forEach((t) => {
    const head = t.querySelector("tr");
    if (!head) return;
    head.querySelectorAll("th").forEach((th) => {
      if (th.hasAttribute("data-nosort") || skip.includes(th.textContent.trim())) return;
      th.tabIndex = 0; th.classList.add("sth"); th.title = "Sort";
    });
  });
}
