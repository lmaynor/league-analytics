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
const pct = (p) => `${Math.round(p * 100)}%`;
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
  return `<div class="toolbar"><div class="seg">${items.map(([k, l]) => `<button class="${k === cur ? "on" : ""}${tab === "matchups" && k === "trades" && tradeNews() ? " has-news" : ""}" onclick="setSub('${tab}','${k}')">${l}</button>`).join("")}</div></div><div id="panel"></div>`;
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
    if (sub === "cheerios") await loadCheerios(S.regYear || S.season || S.meta.current);
    else await loadSeason();
  } else if (tab === "history") {
    await Promise.all([loadLazy("history"), loadLazy("records"), loadLazy("supers")]);
  }
}

function go(tab) {
  S.tab = tab;
  const sub = S.sub[tab] || store.get("sub-" + tab);
  location.hash = sub ? tab + "/" + sub : tab;
  document.querySelectorAll("#tabs button, #tabbar button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  window.scrollTo(0, 0);
  $("#season-select").parentElement.style.display = NO_SEASON.includes(tab) ? "none" : "";
  ensureTab(tab).then(() => { if (S.tab === tab) render(); });
}
function render() { (TABS[S.tab] || TABS.matchups || TABS.scoreboard)(); markSortable($("#view"), ["Finish by Season", "#"]); }


/* click a header on any table.sortable to sort by that column */
$("#view").addEventListener("click", (e) => sortBy(e.target.closest("table.sortable th")));
$("#view").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { const th = e.target.closest("table.sortable th"); if (th) { e.preventDefault(); sortBy(th); } } });
function sortBy(th) {
  if (!th) return;
  const table = th.closest("table"), idx = [...th.parentElement.children].indexOf(th);
  const body = [...table.querySelectorAll("tr")].filter((r) => r !== th.parentElement && !r.classList.contains("nosort"));
  const val = (r) => { const c = r.children[idx]; const raw = c.dataset.v ?? (c.querySelector("b")?.textContent || c.textContent).trim();
    const n = parseFloat(String(raw).replace("−", "-").replace(/[^0-9.+-]/g, "")); return /^[\s+−-]?\.?\d/.test(String(raw)) && !isNaN(n) ? n : String(raw).toLowerCase(); };
  const text = typeof val(body[0]) === "string";
  const dir = th.dataset.dir === "desc" ? "asc" : th.dataset.dir === "asc" ? "desc" : (text ? "asc" : "desc");
  table.querySelectorAll("th").forEach((h) => { delete h.dataset.dir; h.removeAttribute("aria-sort"); });
  th.dataset.dir = dir; th.setAttribute("aria-sort", dir === "asc" ? "ascending" : "descending");
  body.sort((a, b) => { const x = val(a), y = val(b); const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)); return dir === "asc" ? r : -r; });
  const parent = body[0].parentElement; body.forEach((r) => parent.insertBefore(r, parent.querySelector("tr.nosort") || null));
}
function markSortable(root, skip = []) {
  root.querySelectorAll("table.sortable").forEach((t) => t.querySelector("tr").querySelectorAll("th").forEach((th, i) => { if (!skip.includes(th.textContent.trim())) { th.tabIndex = 0; th.classList.add("sth"); th.title = "Sort"; } }));
}

;
/* Odds: per-category win probabilities, the biggest-swings strip and tonight's players.
   Shared by the Scoreboard's Full view. */
function oddsHeader(L) {
  const asof = new Date(L.asof_ms).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  const top = L.sweat.slice(0, 8);
  const ir = L.injury_report;
  const inj = ir?.used ? ` · Injuries per the NBA report of ${new Date(ir.asof).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${ir.teams_pending ? `, ${ir.teams_pending} teams not filed yet` : ""}` : "";
  return `<div class="sub">Odds as of ${asof} · ${L.sims.toLocaleString()} simulations of the rest of the week${inj}</div>
    <div class="banner">${L.final_day ? "Final Day of the Week" : `Week ends ${new Date(L.end_date + "T12:00").toLocaleDateString([], { weekday: "long" })}`}
      <small>${L.games_left} lineup player-games left across the league</small></div>
    ${top.length ? `<h2>Biggest Category Swings</h2>
    <div class="sweatlist">${top.map((s, k) => swingChip(s, k)).join("")}</div>` : ""}
    <div class="toolbar"><span class="sub">Sort categories</span>
      <div class="seg"><button class="${S.sort === "sweat" ? "on" : ""}" onclick="setSort('sweat')">Closest first</button><button class="${S.sort === "std" ? "on" : ""}" onclick="setSort('std')">Standard order</button></div></div>`;
}
function swingChip(s, k) {
  const homeFav = s.p_home >= 1 - s.p_home - s.p_tie;
  const label = s.state === "toss-up" ? "Toss-up" : `${pct(homeFav ? s.p_home : 1 - s.p_home - s.p_tie)} ${esc(homeFav ? s.home_name : s.away_name)}`;
  return `<div class="sw" role="button" tabindex="0" onclick="jump(${s.matchup})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();jump(${s.matchup})}">
    <div><span class="rk">${k + 1}</span><b>${s.label}</b> <span class="pill">${label}</span></div>
    <div class="nm">${fmt(s.hv, s.cat)} vs ${fmt(s.av, s.cat)}</div>
    <div class="nm">${esc(s.home_name)}: <b>${s.win_if_home != null ? pct(s.win_if_home) : "–"}</b> if they win it, <b>${s.win_if_away != null ? pct(s.win_if_away) : "–"}</b> if not</div></div>`;
}
window.setSort = (v) => { S.sort = v; scoreboard(); };
window.jump = (i) => goCard(i);
window.toggle = (key) => { S.open.has(key) ? S.open.delete(key) : S.open.add(key); scoreboard(); };

/* Rolling win chance for this matchup (only shown once its odds are public).
   One point per finished day from the daily replay, then today's logged
   snapshots: a new point lands only when the chance moves, so dead hours
   add nothing and the evenly spaced axis never shows a flat overnight run. */
function rollChart(m) {
  const season = S.race?.seasons?.[S.meta.current] || {};
  const daily = season.matchup_daily?.[m.home] || [];
  const intra = season.matchup_live_trail?.[m.home] || [];
  const raw = [...daily, ...intra, m.p_home_win].filter((v) => v != null);
  const pts = raw.filter((v, i) => i === 0 || v !== raw[i - 1]);
  if (pts.length < 2 || m.hidden) return "";
  const W = 300, H = 72, P = 8;
  const x = (i) => P + (i / (pts.length - 1)) * (W - 2 * P);
  const y = (p) => P + (1 - p) * (H - 2 * P);
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return `<div class="roll"><div class="roll-head"><span>${esc(m.home_name)} win chance this week</span><b>${pct(last)}</b></div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${esc(m.home_name)} win chance this week">
      <line x1="${P}" x2="${W - P}" y1="${y(0.5)}" y2="${y(0.5)}" class="roll-mid"/>
      <path d="${path}" fill="none" stroke="var(--color-accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="3.5" fill="var(--color-accent)"/></svg></div>`;
}

function oddsCard(m) {
  const cats = [...m.cats];
  if (S.sort === "sweat") cats.sort((a, b) => (b.sweat - a.sweat) || (Math.abs(a.p_home - 0.5) - Math.abs(b.p_home - 0.5)));
  const ph = m.p_home_win, pa = m.p_away_win, pt = m.p_tie;
  const maxSweat = Math.max(...m.cats.map((c) => c.sweat));
  return `<div class="card mu" id="mu${m.i}">
    <div class="mu-head">
      <div class="teams">
        <div class="tm h">${esc(m.home_name)}<small>${esc(m.home_owner)}</small></div>
        <div class="score">${m.now.hw}–${m.now.aw}${m.now.t ? `–${m.now.t}` : ""}<small>now</small></div>
        <div class="tm a">${esc(m.away_name)}<small>${esc(m.away_owner)}</small></div>
      </div>
      <div class="wp"><div class="h" style="width:${ph * 100}%">${ph >= .12 ? pct(ph) : ""}</div>${pt >= .03 ? `<div class="t" style="width:${pt * 100}%">${pt >= .08 ? "tie" : ""}</div>` : ""}<div class="a" style="width:${pa * 100}%">${pa >= .12 ? pct(pa) : ""}</div></div>
      <div class="sub" style="margin-top:4px">Projected finish ${m.exp_home_cats.toFixed(1)} – ${m.exp_away_cats.toFixed(1)} categories</div>
    </div>
    ${rollChart(m)}
    <div class="cats">${cats.map((c) => catRow(m, c, maxSweat)).join("")}</div>
    <div class="tonight">${side(m.home_side, m.home_name, "h")}${side(m.away_side, m.away_name, "a")}</div>
    ${cheeriosBlock({ home: m.home }, { name: m.home_name }, { name: m.away_name })}
    ${swapsBlock({ home: m.home }, { name: m.home_name }, { name: m.away_name })}
  </div>`;
}

const STATE = { "locked-home": "Locked", "locked-away": "Locked", "lean-home": "Leaning", "lean-away": "Leaning", "edge-home": "Slight edge", "edge-away": "Slight edge", "toss-up": "Toss-up" };
function catRow(m, c, maxSweat) {
  const p = c.p_home + c.p_tie / 2;
  const dev = Math.abs(p - 0.5) * 2; // 0 toss-up .. 1 locked
  const winH = c.reverse ? c.hv < c.av : c.hv > c.av, winA = c.reverse ? c.av < c.hv : c.av > c.hv;
  const hot = c.sweat >= 0.08 && c.sweat >= maxSweat * 0.5;
  const key = `${m.home}-${c.id}`;
  const open = S.open.has(key);
  const side = p >= 0.5 ? "h" : "a";
  const fill = c.state === "toss-up" ? "toss" : side;
  return `<div class="cat ${hot ? "sweatrow" : ""}" role="button" tabindex="0" aria-expanded="${open}" onclick="toggle('${key}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();toggle('${key}')}">
    <div class="v h ${winH ? "win" : winA ? "lose" : ""}">${fmt(c.hv, c.id)}</div>
    <div class="mid"><div class="lab">${hot ? '<span class="flame">SWEAT</span>' : ""}${c.label}<span class="st">${STATE[c.state]} · ${pct(Math.max(c.p_home, c.p_away))}${c.p_tie > 0.04 ? ` · tie ${pct(c.p_tie)}` : ""}</span></div>
      <div class="meter"><i class="${fill}" style="width:${dev * 50}%"></i></div></div>
    <div class="v a ${winA ? "win" : winH ? "lose" : ""}">${fmt(c.av, c.id)}</div>
    ${open ? detail(m, c) : ""}
  </div>`;
}

function detail(m, c) {
  const names = (a) => a.length ? a.map((x) => esc(x.name)).join(", ") : "nobody left";
  const nowGap = (c.hv ?? 0) - (c.av ?? 0);
  const ahead = (c.reverse ? nowGap < 0 : nowGap > 0) ? m.home_name : m.away_name;
  const behind = ahead === m.home_name ? m.away_name : m.home_name;
  const marg = PCT.has(c.id) ? `${(Math.abs(nowGap) * 100).toFixed(1)} pts` : Math.abs(Math.round(nowGap));
  const projGap = PCT.has(c.id) ? `${(Math.abs(c.gap_mean) * 100).toFixed(1)} pts` : Math.abs(c.gap_mean).toFixed(1);
  const sd = PCT.has(c.id) ? `${(c.gap_sd * 100).toFixed(1)} pts` : c.gap_sd.toFixed(1);
  const leaderProj = (c.reverse ? c.gap_mean < 0 : c.gap_mean > 0) ? m.home_name : m.away_name;
  const watchLabel = PCT.has(c.id) ? "most shots left" : "most to add";
  return `<div class="detail" onclick="event.stopPropagation()">
    <div><b>${esc(ahead)}</b> leads ${c.label} by ${marg}. Projected final margin: <b>${esc(leaderProj)}</b> by ${projGap} (typical swing ±${sd}).</div>
    <div>Winning this category moves the matchup by <b>${Math.round(c.swing * 100)} pts</b> of win probability${c.swing < 0.05 ? " (barely matters)" : ""}.</div>
    <div>${esc(m.home_name)}, ${watchLabel}: ${names(c.watch_h)}</div>
    <div>${esc(m.away_name)}, ${watchLabel}: ${names(c.watch_a)}</div></div>`;
}

/* "Shai Gilgeous-Alexander" -> "S. Gilgeous-Alexander"; suffixes like Jr. stay put */
const initialed = (n) => { const w = n.trim().split(/\s+/); return w.length > 1 ? `${w[0][0]}. ${w.slice(1).join(" ")}` : n; };

function side(s, name, cls) {
  const chips = s.tonight.slice(0, 12).map((p) => {
    const t = p.status === "upcoming" ? new Date(p.t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    return `<span class="chip" title="${esc(p.name)}: ${p.pro} v ${p.opp}"><span class="dot ${p.status}"></span><span class="nm">${esc(initialed(p.name))}</span>${t ? `<em>${t}</em>` : ""}</span>`;
  }).join("");
  return `<div><h4 class="${cls}">${esc(name)} · ${s.player_games_left} player-games left</h4><div class="chips">${chips || '<span class="sub">No lineup players have a game today</span>'}</div></div>`;
}

;
/* Scoreboard: the current matchup week. Compact shows scores; Full adds live odds, the closest
   categories and who plays tonight. Auto picks Full on the final day of the week. */
const todayET = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const isFinalDay = (L) => !!(L?.active && (L.final_day || L.end_date === todayET()));
const weekDone = (w) => !!w && w.matchups.length > 0 && w.matchups.every((m) => (m.hw + m.aw + (m.t || 0)) >= 9);
function detailMode(L) {
  const pref = store.get("detail", "auto");
  return pref === "auto" ? (isFinalDay(L) ? "full" : "compact") : pref;
}
window.setDetail = (v) => { store.set("detail", v); scoreboard(); };

/* per-category odds under each score: "Locked 100%", "Toss-up 52%" */
function odds_(lm, id) {
  if (lm?.hidden) return "";
  const c = lm?.cats.find((x) => x.id === id);
  return c ? `<span class="st">${STATE[c.state]} · ${pct(Math.max(c.p_home, c.p_away))}</span>` : "";
}

/* Phones: a strip of matchup tiles over a swipe-and-snap row of cards, like a native scoreboard. */
const isPhone = () => window.matchMedia("(max-width: 700px)").matches;
function tiles(list) {
  return `<div class="tiles" id="tiles" style="--n:${list.length}">${list.map((x, i) => `<button class="tile${i === 0 ? " on" : ""}" onclick="goCard(${i})" aria-label="${esc(x.h)} versus ${esc(x.a)}">
    <span class="tt">${esc(x.h)}</span><b>${x.hw}–${x.aw}${x.t ? `–${x.t}` : ""}</b><span class="tt">${esc(x.a)}</span></button>`).join("")}</div>`;
}
const deckStep = (deck) => deck.firstElementChild.offsetWidth + 12;  // card width plus the gap
window.goCard = (i) => {
  const deck = $("#deck");
  if (!deck) return;
  haptic(); S.quiet = true; setTimeout(() => { S.quiet = false; }, 700);
  if (isPhone()) {
    const shift = deck.querySelector(":scope > [data-clone]") ? 1 : 0;
    deck.scrollTo({ left: deckStep(deck) * (i + shift), behavior: "smooth" });
    window.scrollTo({ top: Math.max(0, deck.getBoundingClientRect().top + scrollY - 70), behavior: "smooth" });
  } else deck.children[i]?.scrollIntoView({ behavior: "smooth", block: "start" });
};
let deckRO, deckScroll;
function wireDeck() {
  deckRO?.disconnect();
  const deck = $("#deck");
  if (deckScroll?.el) { deckScroll.el.removeEventListener("scroll", deckScroll.fn); deckScroll.el.removeEventListener("scrollend", deckScroll.end); }
  if (!deck || !isPhone()) { if (deck) deck.style.height = ""; return; }
  const real = [...deck.children], n = real.length, tl = [...document.querySelectorAll("#tiles .tile")];
  if (n > 1) {  // a copy of the last card before the first and of the first after the last makes the swipe loop
    const copy = (c) => { const k = c.cloneNode(true); k.removeAttribute("id"); k.dataset.clone = "1"; k.setAttribute("aria-hidden", "true"); k.inert = true; return k; };
    deck.insertBefore(copy(real[n - 1]), real[0]);
    deck.appendChild(copy(real[0]));
  }
  const shift = n > 1 ? 1 : 0, step = deckStep(deck);
  const fit = (i) => { deck.style.height = real[i].offsetHeight + "px"; };
  const mark = (i) => {  // i is the real card index
    if (i === S.cardIx) return;
    if (S.cardIx >= 0 && !S.quiet) haptic();  // a swipe landed on a new card
    S.cardIx = i;
    tl.forEach((t, k) => t.classList.toggle("on", k === i));
  };
  const domIndex = () => Math.max(0, Math.min(n - 1 + 2 * shift, Math.round(deck.scrollLeft / step)));
  const realOf = (k) => (n < 2 ? 0 : k === 0 ? n - 1 : k === n + 1 ? 0 : k - 1);
  const jump = (k) => { deck.style.scrollSnapType = "none"; deck.scrollLeft = step * k; setTimeout(() => { deck.style.scrollSnapType = ""; }, 60); };
  // Resizing the deck while a swipe is still gliding can cancel the snap, so heights and the loop jump wait until it stops.
  const settle = () => {
    const k = domIndex(), i = realOf(k);
    if (n > 1 && (k === 0 || k === n + 1)) jump(i + shift);
    mark(i); fit(i);
  };
  let timer;
  const onScroll = () => { mark(realOf(domIndex())); clearTimeout(timer); timer = setTimeout(settle, 140); };
  deck.addEventListener("scroll", onScroll, { passive: true });
  deck.addEventListener("scrollend", settle);
  deckScroll = { el: deck, fn: onScroll, end: settle };
  deckRO = new ResizeObserver(() => fit(S.cardIx >= 0 ? S.cardIx : 0));
  real.forEach((c) => deckRO.observe(c));
  const start = Math.min(Math.max(S.cardIx ?? 0, 0), n - 1);
  S.cardIx = -1; mark(start); fit(start); jump(start + shift);
}
matchMedia("(max-width: 700px)").addEventListener("change", () => { if (S.tab === "scoreboard") scoreboard(); });  // rebuild the deck (or drop its copies) when the width crosses the phone breakpoint

function scoreCard(m, d, lm) {
  const rev = Object.fromEntries(d.cats.map((c) => [c.id, c.reverse]));
  const lead = (c) => { const h = m.hs[c], a = m.as[c]; if (h == null || a == null || h === a) return 0; return (rev[c] ? h < a : h > a) ? 1 : -1; };
  const h = d.teams[m.home], a = d.teams[m.away];
  const tag = m.tier !== "NONE" ? (m.tier.startsWith("WINNERS") ? "Playoffs" : "Consolation") : lm ? "Live" : "Final";
  const lockNote = lm?.hidden ? `<div class="sub" style="margin-top:6px">Odds unlock when every starter has tipped off (${lm.lock.home[0] + lm.lock.away[0]} of ${lm.lock.home[1] + lm.lock.away[1]} locked).</div>` : "";
  const odds = lm && !lm.hidden ? `<div class="wp"><div class="h" style="width:${lm.p_home_win * 100}%">${lm.p_home_win >= .12 ? pct(lm.p_home_win) : ""}</div>${lm.p_tie >= .03 ? `<div class="t" style="width:${lm.p_tie * 100}%"></div>` : ""}<div class="a" style="width:${lm.p_away_win * 100}%">${lm.p_away_win >= .12 ? pct(lm.p_away_win) : ""}</div></div>
    <div class="sub" style="margin-top:4px">Win chance${lm.p_tie > 0.03 ? ` (tie ${pct(lm.p_tie)})` : ""}</div>` : "";
  return `<div class="card mu">
    <div class="mu-head"><div class="teams">
      <div class="tm h ${m.hw > m.aw ? "" : "dim"}">${esc(h.name)}<small>${esc(h.owner_name)}</small></div>
      <div class="score">${m.hw}–${m.aw}${m.t ? `–${m.t}` : ""}<small>${tag}</small></div>
      <div class="tm a ${m.aw > m.hw ? "" : "dim"}">${esc(a.name)}<small>${esc(a.owner_name)}</small></div></div>${odds}${lockNote}</div>
    <div class="cats">${d.cats.map((c) => { const l = lead(c.id);
      return `<div class="cat sb" style="cursor:default"><div class="v h ${l > 0 ? "win" : l < 0 ? "lose" : ""}">${fmt(m.hs[c.id], c.id)}</div>
        <div class="mid"><div class="lab">${c.label}${odds_(lm, c.id)}</div></div><div class="v a ${l < 0 ? "win" : l > 0 ? "lose" : ""}">${fmt(m.as[c.id], c.id)}</div></div>`; }).join("")}</div>${cheeriosBlock(m, h, a)}${swapsBlock(m, h, a)}</div>`;
}

function scoreboard() {
  const d = S.seasons[S.meta.current] || D();
  const L = S.live;
  const weeks = d.weeks.map((w) => w.mp);
  if (S.week == null || !weeks.includes(S.week)) S.week = d.current_mp && weeks.includes(d.current_mp) ? d.current_mp : weeks[weeks.length - 1];
  const w = d.weeks.find((x) => x.mp === S.week);
  const isLive = !!(L?.active && L.mp === S.week);
  const pref = store.get("detail", "auto");
  const full = isLive && detailMode(L) === "full" && L.matchups.some((m) => !m.hidden);  // nothing to show in Full until a matchup's odds unlock
  const seg = isLive ? `<div class="seg">${[["auto", "Auto"], ["compact", "Compact"], ["full", "Full"]].map(([k, l]) => `<button class="${pref === k ? "on" : ""}" onclick="setDetail('${k}')">${l}</button>`).join("")}</div>` : "";
  const weekName = (w) => `Week ${w.mp}${w.matchups[0]?.tier?.startsWith("WINNERS") ? " (Playoffs)" : ""}${w.mp === d.current_mp ? (L?.active && L.mp === w.mp ? " (Live)" : weekDone(w) ? " (Final)" : " (Current)") : ""}`;
  const picker = `<label class="wksel">Week <select onchange="S.week=+this.value;scoreboard()" aria-label="Choose a week">${[...d.weeks].reverse().map((w) => `<option value="${w.mp}"${w.mp === S.week ? " selected" : ""}>${weekName(w)}</option>`).join("")}</select></label>`;
  const toggle = `<div class="toolbar">${seg}${picker}</div>`;
  let body;
  if (full) {
    const list = L.matchups.map((m) => ({ h: m.home_owner, a: m.away_owner, hw: m.now.hw, aw: m.now.aw, t: m.now.t }));
    const byHome = Object.fromEntries(w.matchups.map((x) => [x.home, x]));
    body = `${oddsHeader(L)}${tiles(list)}<div class="grid deck" id="deck">${L.matchups.map((m, i) => (m.hidden ? scoreCard(byHome[m.home], d, m) : oddsCard({ ...m, i }))).join("")}</div>`;
  } else {
    const live = (m) => (isLive ? L.matchups.find((x) => x.home === m.home) : null);
    const list = w.matchups.map((m) => ({ h: d.teams[m.home].owner_name, a: d.teams[m.away].owner_name, hw: m.hw, aw: m.aw, t: m.t }));
    body = `${tiles(list)}<div class="grid deck" id="deck" style="margin-top:12px">${w.matchups.map((m) => scoreCard(m, d, live(m))).join("")}</div>`;
  }
  panel().innerHTML = `${toggle}<h1>Week ${S.week} ${full ? "Sweat Board" : "Scoreboard"}</h1>
    ${isLive ? `<div class="sub">Live snapshot as of the last refresh.</div>` : S.week === d.current_mp ? (weekDone(w) ? `<div class="sub">Final.</div>` : "") : `<div class="sub">Final.</div>`}${body}`;
  wireDeck();
}

function makeAwardCard({ badge, badgeClass = "", metric, title, subtitle, narrative }) {
  return `<div class="award-card">
    <div class="award-card-top">
      <span class="award-badge ${badgeClass}">${badge}</span>
      <span class="award-metric">${metric}</span>
    </div>
    <div class="award-card-main">
      <div class="award-title">${esc(title)}</div>
      <div class="award-subtitle">${esc(subtitle)}</div>
    </div>
    ${narrative ? `<div class="award-narrative">${narrative}</div>` : ""}
  </div>`;
}

function weeklyRecap() {
  const d = S.seasons[S.meta.current] || D();
  const L = S.live;
  const weeks = d.weeks.map((w) => w.mp);
  if (S.week == null || !weeks.includes(S.week)) {
    S.week = d.current_mp && weeks.includes(d.current_mp) ? d.current_mp : weeks[weeks.length - 1];
  }
  const w = d.weeks.find((x) => x.mp === S.week);
  const isLive = !!(L?.active && L.mp === S.week);
  const weekName = (wk) => `Week ${wk.mp}${wk.matchups[0]?.tier?.startsWith("WINNERS") ? " (Playoffs)" : ""}${wk.mp === d.current_mp ? (L?.active && L.mp === wk.mp ? " (Live)" : weekDone(wk) ? " (Final)" : " (Current)") : ""}`;
  const picker = `<label class="wksel">Week <select onchange="S.week=+this.value;weeklyRecap()" aria-label="Choose a week">${[...d.weeks].reverse().map((wk) => `<option value="${wk.mp}"${wk.mp === S.week ? " selected" : ""}>${weekName(wk)}</option>`).join("")}</select></label>`;

  const currSeason = String(S.season || S.meta.current);
  const awardObj = S.lineup?.seasons?.[currSeason]?.[String(S.week)];
  const worst = awardObj?.worst || awardObj;
  const mvp = awardObj?.best;

  const cards = [];

  // Weekly MVP: highest player score among starters
  if (mvp) {
    cards.push(makeAwardCard({
      badge: "👑 Weekly MVP",
      badgeClass: "good",
      metric: `+${mvp.score.toFixed(1)} Rating`,
      title: mvp.name,
      subtitle: `${mvp.owner} · ${mvp.team}`,
      narrative: `Started ${mvp.starts} games, setting the league high-water mark for weekly player performance.`
    }));
  }

  // Cardboard Starter: lowest score by a healthy starter
  if (worst) {
    cards.push(makeAwardCard({
      badge: "🗑️ Cardboard Starter",
      badgeClass: "bad",
      metric: `${worst.score.toFixed(1)} Rating`,
      title: worst.name,
      subtitle: `${worst.owner} · ${worst.team}`,
      narrative: `Started ${worst.starts} healthy games and bottomed out with the lowest starter score in the league.`
    }));
  }

  // Miracle Stat: the single-game line most unlikely for the player who produced it
  const miracle = awardObj?.miracle;
  if (miracle) {
    const nouns = { PTS: "points", REB: "rebounds", AST: "assists", STL: "steals", BLK: "blocks", "3PM": "threes" };
    cards.push(makeAwardCard({
      badge: "✨ Miracle Stat",
      badgeClass: "good",
      metric: `${miracle.value} ${miracle.cat}`,
      title: miracle.name,
      subtitle: `${miracle.owner} · ${miracle.team}`,
      narrative: `Put up ${miracle.value} ${nouns[miracle.cat]} in a single game, ${miracle.z} standard deviations above his ${miracle.avg} per-game average this season${miracle.season_high ? ", a season high" : ""}.`
    }));
  }

  // Disaster Stat: the negative miracle, a turnover binge or a free-throw meltdown
  const disaster = awardObj?.disaster;
  if (disaster) {
    const worstClause = disaster.season_worst ? ", a season worst" : "";
    cards.push(makeAwardCard({
      badge: "💥 Disaster Stat",
      badgeClass: "bad",
      metric: disaster.cat === "TO" ? `${disaster.value} TO` : `${disaster.value} missed ${disaster.cat}`,
      title: disaster.name,
      subtitle: `${disaster.owner} · ${disaster.team}`,
      narrative: disaster.cat === "TO"
        ? `Committed ${disaster.value} turnovers in a single game, ${disaster.z} standard deviations above his ${disaster.avg} per-game average this season${worstClause}.`
        : disaster.cat === "FT"
          ? `Missed ${disaster.value} free throws in a single game (${disaster.detail} at the line), ${disaster.z} standard deviations above his ${disaster.avg} per-game average this season${worstClause}.`
          : `Missed ${disaster.value} shots in a single game (${disaster.detail} from the field), ${disaster.z} standard deviations above his ${disaster.avg} per-game average this season${worstClause}.`
    }));
  }

  // Biggest Throw: largest win-probability drop
  const drama = S.collapse?.seasons?.[currSeason]?.[String(S.week)];
  if (drama) {
    cards.push(makeAwardCard({
      badge: "🪓 Biggest Throw",
      badgeClass: "drama",
      metric: `Peaked at ${Math.round(drama.peak * 100)}%`,
      title: drama.team,
      subtitle: `${drama.owner} vs ${drama.opp}`,
      narrative: `Held a commanding ${Math.round(drama.peak * 100)}% win chance before choking away the lead to lose ${drama.final}–${drama.final_opp}.`
    }));
  }

  // Bench Regret: optimal bench-to-starter swap
  const swapsWeek = S.swaps?.weeks?.[String(S.week)] || [];
  let bestSwap = null, swapTeam = null;
  for (const sw of swapsWeek) {
    const h = d.teams[sw.home], a = d.teams[sw.away];
    for (const [list, tm] of [[sw.home_swaps, h], [sw.away_swaps, a]]) {
      for (const s of (list || [])) {
        if (!bestSwap || s.cats > bestSwap.cats || (s.to[0] > s.to[1] && bestSwap.to[0] <= bestSwap.to[1])) {
          bestSwap = s;
          swapTeam = tm;
        }
      }
    }
  }
  if (bestSwap && swapTeam) {
    const flipped = bestSwap.to[0] > bestSwap.to[1] && bestSwap.from[0] <= bestSwap.from[1];
    cards.push(makeAwardCard({
      badge: "🤦 Bench Regret",
      badgeClass: "bad",
      metric: flipped ? `<span class="flip">Would have flipped the matchup</span>` : `Cost ${bestSwap.cats} Cat${bestSwap.cats === 1 ? "" : "s"}`,
      title: swapTeam.name,
      subtitle: `${swapTeam.owner_name} · Start ${bestSwap.in} over ${bestSwap.out}`,
      narrative: `Leaving <b>${esc(bestSwap.in)}</b> on the bench turned a ${bestSwap.to[0]}–${bestSwap.to[1]} win into a ${bestSwap.from[0]}–${bestSwap.from[1]} loss.`
    }));
  }

  // Weekly xWin Analysis: schedule fortune and misfortune
  const finished = w.matchups.filter((m) => m.hw + m.aw + m.t > 0);
  if (finished.length && !isLive) {
    const rev = Object.fromEntries(d.cats.map((c) => [c.id, c.reverse]));
    const teamStats = {};
    for (const m of finished) {
      teamStats[m.home] = { won: m.hw > m.aw, score: `${m.hw}–${m.aw}${m.t ? `–${m.t}` : ""}`, stats: m.hs, team: d.teams[m.home] };
      teamStats[m.away] = { won: m.aw > m.hw, score: `${m.aw}–${m.hw}${m.t ? `–${m.t}` : ""}`, stats: m.as, team: d.teams[m.away] };
    }
    const tids = Object.keys(teamStats);
    const xWins = {};
    for (const tid of tids) {
      let xw = 0;
      for (const oid of tids) {
        if (oid === tid) continue;
        let cw = 0, cl = 0;
        for (const c of d.cats) {
          const vT = teamStats[tid].stats[c.id], vO = teamStats[oid].stats[c.id];
          if (vT == null || vO == null || vT === vO) continue;
          if (rev[c.id] ? vT < vO : vT > vO) cw++;
          else cl++;
        }
        if (cw > cl) xw += 1;
        else if (cw === cl) xw += 0.5;
      }
      xWins[tid] = xw;
    }

    // Won with lowest xWin
    const winners = tids.filter((t) => teamStats[t].won).sort((a, b) => xWins[a] - xWins[b]);
    if (winners.length && xWins[winners[0]] <= 4.0) {
      const lucky = teamStats[winners[0]];
      const xwVal = xWins[winners[0]];
      cards.push(makeAwardCard({
        badge: "🍀 Lucky Bastard",
        badgeClass: "lucky",
        metric: `${xwVal.toFixed(1)}/9 xWins`,
        title: lucky.team.name,
        subtitle: `${lucky.team.owner_name} · Won ${lucky.score}`,
        narrative: `Escaped with a ${lucky.score} victory despite a ${xwVal.toFixed(1)}/9 xWin performance (would have lost to ${9 - Math.floor(xwVal)} other teams).`
      }));
    }

    // Lost with highest xWin
    const losers = tids.filter((t) => !teamStats[t].won).sort((a, b) => xWins[b] - xWins[a]);
    if (losers.length && xWins[losers[0]] >= 5.0) {
      const unlucky = teamStats[losers[0]];
      const xwVal = xWins[losers[0]];
      cards.push(makeAwardCard({
        badge: "⚡ Tough Luck",
        badgeClass: "drama",
        metric: `${xwVal.toFixed(1)}/9 xWins`,
        title: unlucky.team.name,
        subtitle: `${unlucky.team.owner_name} · Lost ${unlucky.score}`,
        narrative: `Put up a dominant ${xwVal.toFixed(1)}/9 xWin performance that would have beaten ${Math.floor(xwVal)} other teams, but caught the wrong opponent.`
      }));
    }

    // Closest and most lopsided margins
    const sortedByMargin = [...finished].sort((a, b) => Math.abs(a.hw - a.aw) - Math.abs(b.hw - b.aw));
    const closest = sortedByMargin[0];
    if (closest && Math.abs(closest.hw - closest.aw) <= 1) {
      const h = d.teams[closest.home], a = d.teams[closest.away];
      cards.push(makeAwardCard({
        badge: "🍿 Nailbiter",
        badgeClass: "drama",
        metric: "1 Cat Margin",
        title: `${h.name} vs ${a.name}`,
        subtitle: `Final: ${closest.hw}–${closest.aw}${closest.t ? `–${closest.t}` : ""}`,
        narrative: "A down-to-the-wire cardiac sweat that was decided by the skin of their teeth on Sunday night."
      }));
    }

    const biggest = sortedByMargin[sortedByMargin.length - 1];
    if (biggest && Math.abs(biggest.hw - biggest.aw) >= 3) {
      const winner = biggest.hw > biggest.aw ? d.teams[biggest.home] : d.teams[biggest.away];
      const loser = biggest.hw > biggest.aw ? d.teams[biggest.away] : d.teams[biggest.home];
      cards.push(makeAwardCard({
        badge: "🚜 Beatdown",
        badgeClass: "good",
        metric: `+${Math.abs(biggest.hw - biggest.aw)} Cat Victory`,
        title: `${winner.name} over ${loser.name}`,
        subtitle: `Final: ${Math.max(biggest.hw, biggest.aw)}–${Math.min(biggest.hw, biggest.aw)}`,
        narrative: "A ruthless, lopsided statement win that completely dismantled the opponent from day one."
      }));
    }
  }

  // ICU Ward: team with the most starter absences
  const cheeriosWeek = S.cheerios?.seasons?.[currSeason]?.weeks?.[String(S.week)] || [];
  let maxAbsences = 0, icuTeam = null, icuNames = [];
  for (const ch of cheeriosWeek) {
    const h = d.teams[ch.home], a = d.teams[ch.away];
    for (const [side, tm] of [[ch.home_side, h], [ch.away_side, a]]) {
      if (side && side.games > maxAbsences) {
        maxAbsences = side.games;
        icuTeam = tm;
        icuNames = side.missed.map((p) => p.name);
      }
    }
  }
  if (icuTeam && maxAbsences >= 2) {
    cards.push(makeAwardCard({
      badge: "🩹 ICU Ward",
      badgeClass: "bad",
      metric: `${maxAbsences} Missed Starts`,
      title: icuTeam.name,
      subtitle: `${icuTeam.owner_name} · Injury Ward`,
      narrative: `Hit hardest by the injury bug with ${maxAbsences} missed starter games (${icuNames.slice(0, 3).join(", ")}).`
    }));
  }

  // Completed Trades Award
  const weekTrades = S.trades?.weeks?.[String(S.week)] || [];
  for (const tr of weekTrades) {
    const v = tr.verdict || {};
    const cls = v.classification || {};
    const ga = tr.grade_a || {};
    const gb = tr.grade_b || {};
    const winnerName = v.winner_name || (tr.winner_id ? (tr.winner_id === tr.team_a.id ? tr.team_a.name : tr.team_b.name) : "Even");
    const pA = tr.players_a.map((p) => p.name).join(", ");
    const pB = tr.players_b.map((p) => p.name).join(", ");
    cards.push(`<div class="award-link" onclick="openTradeReceipt('${tr.id}')" role="button" tabindex="0" title="View the full receipt">${makeAwardCard({
      badge: cls.name ? `🤝 ${cls.name}` : "🤝 Blockbuster Trade",
      badgeClass: v.outcome === "clear_win" ? "drama" : v.outcome === "win_win" ? "good" : "drama",
      metric: `${ga.grade || "C"} vs ${gb.grade || "C"}`,
      title: `${tr.team_a.name} ⇄ ${tr.team_b.name}`,
      subtitle: `${tr.team_a.owner || tr.team_a.name} & ${tr.team_b.owner || tr.team_b.name}`,
      narrative: `${cls.roast ? `${esc(cls.roast)} ` : ""}Verdict: <b>${esc(v.outcome_label || "Fair Trade")}</b> (${esc(v.margin_str || tr.margin)}).`
    })}<div class="award-more">Full receipt →</div></div>`);
  }

  const debriefs = w.matchups.map((m) => {
    const h = d.teams[m.home], a = d.teams[m.away];
    const sw = swapsBlock(m, h, a, S.week);
    const ch = cheeriosBlock(m, h, a, S.week);
    return `<div class="card" style="margin-top:12px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;padding-bottom:8px;border-bottom:1px solid var(--color-rule)">
        <div><b>${esc(h.name)}</b> <span class="sub" style="display:inline">(${esc(h.owner_name)})</span> vs <b>${esc(a.name)}</b> <span class="sub" style="display:inline">(${esc(a.owner_name)})</span></div>
        <div style="font-weight:600;font-family:var(--font-display);font-size:16px">${m.hw}–${m.aw}${m.t ? `–${m.t}` : ""}</div>
      </div>
      ${sw || '<div class="sub" style="margin-top:8px">No bench regrets this week.</div>'}
      ${ch}
    </div>`;
  }).join("");

  panel().innerHTML = `<div class="toolbar">${picker}</div>
    <h1>Week ${S.week} Recap</h1>
    ${isLive ? `<div class="sub">In-progress week. Awards finalize when all games finish.</div>` : ""}
    <div class="awards-grid">
      ${cards.join("")}
    </div>
    <h2 style="margin-top:28px">Trades Debrief</h2>
    ${tradesDebrief(S.week)}
    <h2 style="margin-top:28px">Matchup Debriefs</h2>
    ${debriefs}`;
}

function tradesDebrief(mp) {
  const weekTrades = S.trades?.weeks?.[String(mp)] || [];
  if (!weekTrades.length) {
    return `<div class="card" style="margin-top:10px;padding:12px 14px;display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center">
      <div>
        <b>No trades completed in Week ${mp}</b>
      </div>
      <button class="pill pill-btn" onclick="setSub('matchups','trades');go('matchups')">Trade Machine →</button>
    </div>`;
  }

  const gradeClass = (g) => {
    if (!g) return "grade-c";
    const letter = g.charAt(0).toLowerCase();
    return `grade-${letter}`;
  };

  return weekTrades.map((t) => {
    const v = t.verdict || {};
    const cls = v.classification || {};
    const ga = t.grade_a || {};
    const gb = t.grade_b || {};
    const pA = t.players_a.map((p) => p.name).join(", ");
    const pB = t.players_b.map((p) => p.name).join(", ");
    const pAIds = JSON.stringify(t.players_a.map((p) => p.id));
    const pBIds = JSON.stringify(t.players_b.map((p) => p.id));
    const outcome = v.outcome || "fair_trade";
    const outcomeLabel = v.outcome_label || "Fair Trade";

    const tagsHtml = (cls.tags || []).map((tag) => `<span class="pill">${esc(tag)}</span>`).join(" ");

    return `<div class="trade-receipt">
      <div class="receipt-top">
        <div class="receipt-meta">
          <span class="outcome-pill ${outcome}">${esc(outcomeLabel)}</span>
          <span class="pill">${esc(cls.name || "Trade Receipt")}</span>
          ${tagsHtml}
        </div>
        <button class="pill pill-btn" onclick='loadTradeInMachine(${t.team_a.id}, ${t.team_b.id}, ${pAIds}, ${pBIds})'>Load in Trade Machine →</button>
      </div>

      ${cls.roast ? `
        <div class="receipt-quote-box">
          <div class="receipt-roast">${esc(cls.roast)}</div>
        </div>` : ""}

      <div class="receipt-sides">
        <div class="receipt-mgr-card">
          <div class="receipt-mgr-head">
            <div class="receipt-mgr-info">
              <span class="receipt-mgr-name">${esc(t.team_a.name)}</span>
              <span class="receipt-mgr-owner">${esc(t.team_a.owner || "")}</span>
            </div>
            <span class="grade-badge ${gradeClass(ga.grade)}">${ga.grade || "C"}</span>
          </div>
          <div class="receipt-players-box">
            <b>Acquired:</b> ${esc(pA)}
          </div>
          <div style="font-size:12px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:2px">
            <span>Weekly Net: <b>${ga.score !== undefined ? (ga.score > 0 ? `+${ga.score.toFixed(2)}` : ga.score.toFixed(2)) : "0.00"} cats/wk</b></span>
            <span>Confidence: <b>${ga.confidence || "High"}</b></span>
          </div>
          ${ga.fit_benefit ? `<div style="font-size:11.5px;color:var(--color-ink-2);margin-top:2px"><b>Fit:</b> ${esc(ga.fit_benefit)}</div>` : ""}
          ${ga.cost_risk ? `<div style="font-size:11.5px;color:var(--muted)"><b>Risk:</b> ${esc(ga.cost_risk)}</div>` : ""}
        </div>

        <div class="receipt-mgr-card">
          <div class="receipt-mgr-head">
            <div class="receipt-mgr-info">
              <span class="receipt-mgr-name">${esc(t.team_b.name)}</span>
              <span class="receipt-mgr-owner">${esc(t.team_b.owner || "")}</span>
            </div>
            <span class="grade-badge ${gradeClass(gb.grade)}">${gb.grade || "C"}</span>
          </div>
          <div class="receipt-players-box">
            <b>Acquired:</b> ${esc(pB)}
          </div>
          <div style="font-size:12px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:2px">
            <span>Weekly Net: <b>${gb.score !== undefined ? (gb.score > 0 ? `+${gb.score.toFixed(2)}` : gb.score.toFixed(2)) : "0.00"} cats/wk</b></span>
            <span>Confidence: <b>${gb.confidence || "High"}</b></span>
          </div>
          ${gb.fit_benefit ? `<div style="font-size:11.5px;color:var(--color-ink-2);margin-top:2px"><b>Fit:</b> ${esc(gb.fit_benefit)}</div>` : ""}
          ${gb.cost_risk ? `<div style="font-size:11.5px;color:var(--muted)"><b>Risk:</b> ${esc(gb.cost_risk)}</div>` : ""}
        </div>
      </div>
    </div>`;
  }).join("");
}

function matchupsTab() {
  $("#view").innerHTML = subnav("matchups", [["scoreboard", "Scoreboard"], ["recap", "Weekly Recap"], ["trades", "Trades"]]);
  ({ scoreboard, recap: weeklyRecap, trades: tradesTab }[subTab("matchups", "scoreboard")] || scoreboard)();
}
TABS.matchups = matchupsTab;
TABS.scoreboard = () => go("matchups");

/* Bench Regret: swaps that would be flipping the matchup if a benched player had started instead */
function swapsBlock(m, h, a, wk) {
  const currentWeek = wk || S.week;
  const weekList = S.swaps?.weeks?.[String(currentWeek)] || S.swaps?.matchups || [];
  const sw = weekList.find((x) => x.home === m.home);
  if (!sw) return "";
  const rec = (r) => `${r[0]}-${r[1]}${r[2] ? `-${r[2]}` : ""}`;
  const line = (list, t) => (list || []).map((x) => {
    const flipped = x.to[0] > x.to[1] && x.from[0] <= x.from[1];
    return `<div class="rl"><b>${esc(t.name)}</b>: start <b>${esc(x.in)}</b> over ${esc(x.out)} this week and it's ${rec(x.to)} instead of ${rec(x.from)}.${flipped ? ' <span class="flip">Would have flipped the matchup</span>' : ""}</div>`;
  }).join("");
  const body = line(sw.home_swaps, h) + line(sw.away_swaps, a);
  return body ? `<div class="cheerios swaps"><h4>Bench Regret</h4>${body}</div>` : "";
}

/* Red Cheerios: who missed starts and what a healthy lineup would have meant */
function cheeriosBlock(m, h, a, wk) {
  const currSeason = String(S.season || S.meta.current);
  const currentWeek = wk || S.week;
  const weekMatches = S.cheerios?.seasons?.[currSeason]?.weeks?.[String(currentWeek)] || S.cheerios?.seasons?.[currSeason]?.live || [];
  const entry = weekMatches.find((x) => x.home === m.home);
  if (!entry) return "";
  const rec = (r) => `${r[0]}-${r[1]}${r[2] ? `-${r[2]}` : ""}`;
  const line = (side, t) => {
    if (!side || !side.games) return "";
    const names = side.missed.map((p) => `${esc(p.name)}${p.games > 1 ? ` (${p.games})` : ""}`).join(", ");
    const gain = side.cats_lost ? `, +${side.cats_lost} categor${side.cats_lost === 1 ? "y" : "ies"}` : "";
    return `<div class="rl"><b>${esc(t.name)}</b> missed ${side.games} starter game${side.games === 1 ? "" : "s"}: ${names}.
      Healthy: <b>${rec(side.healthy)}</b>${gain}${side.flips ? ' <span class="flip">Would have flipped the matchup</span>' : ""}</div>`;
  };
  const body = line(entry.home_side, h) + line(entry.away_side, a);
  return `<div class="cheerios"><h4>Red Cheerios, Absences</h4>${body || '<div class="sub">Every starter who was supposed to play has played.</div>'}</div>`;
}

;
/* Standings: one tab, three views (Standings | Power | Categories) sharing the season picker */
function standings() {
  const d = D();
  const rows = d.standings;
  panel().innerHTML = `<h1>${d.season} Standings${d.complete ? "" : " (live)"}</h1>
    <div class="sub">Regular season. xWin is the matchups your weekly totals would win against every team. Luck is actual wins minus xWin.</div>
    <div class="card tbl-wrap" style="margin-top:12px"><table class="sortable">
      <tr><th class="rank">#</th><th class="l">Team</th><th>W-L-T</th><th>Cats</th><th>Cat %</th><th>Last 4</th><th>xWin</th><th>Luck</th><th>1-Cat W</th><th>1-Cat L</th><th>9-0s</th></tr>
      ${rows.map((r) => `<tr><td class="rank">${r.seed}</td><td class="l"><b>${esc(r.name)}</b><span class="sub">${esc(r.owner_name)}</span></td>
        <td data-v="${r.win_pct}">${r.w}-${r.l}-${r.t}</td><td data-v="${r.cat_pct}">${r.cw}-${r.cl}-${r.ct}</td><td>${(r.cat_pct * 100).toFixed(1)}</td><td>${(r.recent_cat_pct * 100).toFixed(0)}</td>
        <td>${r.xw.toFixed(1)}</td><td class="${r.luck > 0 ? "pos" : r.luck < 0 ? "neg" : ""}">${r.luck > 0 ? "+" : r.luck < 0 ? "−" : ""}${Math.abs(r.luck).toFixed(1)}</td>
        <td>${r.one_cat_w}</td><td>${r.one_cat_l}</td><td>${r.sweeps}</td></tr>`).join("")}
    </table></div>`;
}

function power() {
  const d = D();
  const rows = [...d.standings].sort((a, b) => a.power - b.power);
  panel().innerHTML = `<h1>${d.season} Power Ranking</h1>
    <div class="sub">60% season category win rate, 40% last four weeks.</div>
    <div class="card tbl-wrap" style="margin-top:12px"><table class="sortable">
      <tr><th class="rank">#</th><th class="l">Team</th><th>Score</th><th>Season Cat %</th><th>Last 4 Cat %</th><th>Standings</th></tr>
      ${rows.map((r) => `<tr><td class="rank">${r.power}</td><td class="l"><b>${esc(r.name)}</b><span class="sub">${esc(r.owner_name)}</span></td>
        <td>${((0.6 * r.cat_pct + 0.4 * r.recent_cat_pct) * 100).toFixed(1)}</td><td>${(r.cat_pct * 100).toFixed(1)}</td><td>${(r.recent_cat_pct * 100).toFixed(1)}</td>
        <td data-v="${-r.seed}">#${r.seed}</td></tr>`).join("")}
    </table></div>`;
}

function seasonTab() {
  $("#view").innerHTML = subnav("season", [["standings", "Standings"], ["power", "Power"], ["projections", "Projections"]]);
  ({ standings, table: standings, power, projections: race, race }[subTab("season", "standings")] || standings)();
}
TABS.season = seasonTab;
TABS.standings = () => go("season");

;
/* Season Projections & Prediction Markets */
const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][(n % 100 >> 3) ^ 1 && n % 10 < 4 ? n % 10 : 0]}`;
const pctTxt = (p) => (p == null ? "–" : p >= 0.995 ? "100%" : p < 0.005 ? (p > 0 ? "<1%" : "0%") : p < 0.1 ? `${(p * 100).toFixed(1)}%` : `${Math.round(p * 100)}%`);
const recTxt = (r) => `${r[0]}-${r[1]}${r[2] ? `-${r[2]}` : ""}`;
const lbl = (l) => (l === 0 ? "Start" : l === "live" || (typeof l === "string" && l[0] === "d") ? "Live" : `Wk ${l}`);

function spark(trail, isOrdinal = false) {
  if (!trail || !trail.length) return "";
  const w = 84, h = 24;
  if (isOrdinal) {
    const pts = trail.map((p, i) => [
      trail.length < 2 ? w / 2 : (i / (trail.length - 1)) * (w - 6) + 3,
      3 + ((Math.max(1, Math.min(10, p)) - 1) / 9) * (h - 6),
    ]);
    const last = pts[pts.length - 1];
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Position trail">
      <polyline points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.6" fill="currentColor"/></svg>`;
  }
  const top = Math.max(0.15, ...trail);
  const pts = trail.map((p, i) => [
    trail.length < 2 ? w / 2 : (i / (trail.length - 1)) * (w - 6) + 3,
    h - 3 - (p / top) * (h - 6),
  ]);
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Probability trail">
    <polyline points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.6" fill="currentColor"/></svg>`;
}

const MARKETS = {
  title: {
    key: "title",
    label: "Title Odds",
    title: "Championship Odds",
    desc: "Market-implied probability of finishing 1st (regular season champion / #1 seed).",
    series: (t) => t.trail_title || (t.finish ? [t.finish[0]] : [t.p_title || 0]),
    current: (t) => t.p_title ?? (t.finish ? t.finish[0] : 0),
    sort: (a, b) => (b.p_title ?? 0) - (a.p_title ?? 0) || b.proj_wins - a.proj_wins,
    format: pctTxt,
    isOrdinal: false,
  },
  playoffs: {
    key: "playoffs",
    label: "Playoffs (Top 4)",
    title: "Playoff Odds (Top 4)",
    desc: "Simulated probability of clinching a top-4 playoff berth.",
    series: (t) => t.trail_playoffs || (t.finish ? [t.finish.slice(0, 4).reduce((a, b) => a + b, 0)] : [t.p_playoffs || 0]),
    current: (t) => t.p_playoffs ?? (t.finish ? t.finish.slice(0, 4).reduce((a, b) => a + b, 0) : 0),
    sort: (a, b) => (b.p_playoffs ?? 0) - (a.p_playoffs ?? 0) || b.proj_wins - a.proj_wins,
    format: pctTxt,
    isOrdinal: false,
  },
  last: {
    key: "last",
    label: "Chance of Last",
    title: "Odds of Finishing Last",
    desc: "Simulated likelihood of landing in 10th place (Sacko / Last Place punishment spot).",
    series: (t) => t.trail_last || t.trail || [t.p_last || 0],
    current: (t) => t.p_last ?? 0,
    sort: (a, b) => (b.p_last ?? 0) - (a.p_last ?? 0) || a.proj_wins - b.proj_wins,
    format: pctTxt,
    isOrdinal: false,
  },
  finish: {
    key: "finish",
    label: "Final Position",
    title: "Projected Final Position",
    desc: "Projected finish position ladder (1st through 10th place), 1st at the top.",
    series: (t) => t.expect,
    current: (t) => t.expect[t.expect.length - 1],
    sort: (a, b) => a.expect[a.expect.length - 1] - b.expect[b.expect.length - 1],
    format: (v) => ordinal(v),
    isOrdinal: true,
  },
};

function drawMarket(d) {
  const box = $("#market");
  if (!box) return;
  const mode = S.raceMode && MARKETS[S.raceMode] ? S.raceMode : "title";
  const mkt = MARKETS[mode];
  const ids = d.teams.map((t) => t.id).sort((a, b) => a - b);
  const color = (t) => `var(--m${ids.indexOf(t.id) % 10})`;
  const n = d.trail_labels.length, focus = S.raceFocus, T = d.teams.length;

  const modeButtons = Object.values(MARKETS).map((m) =>
    `<button class="${m.key === mode ? "on" : ""}" data-mode="${m.key}">${esc(m.label)}</button>`
  ).join("");

  const legendTeams = [...d.teams].sort(mkt.sort);
  const legend = legendTeams.map((t) => {
    const s = mkt.series(t);
    const cur = s[n - 1] ?? mkt.current(t);
    const prev = n > 1 ? s[n - 2] : cur;
    const dl = mkt.isOrdinal ? prev - cur : Math.round((cur - prev) * 100);
    const dlTxt = dl === 0 ? "" : dl > 0 ? `+${dl}${mkt.isOrdinal ? "" : "%"}` : `−${Math.abs(dl)}${mkt.isOrdinal ? "" : "%"}`;
    return `<button class="mk-row${focus === t.id ? " on" : ""}${focus != null && focus !== t.id ? " dim" : ""}" data-id="${t.id}" aria-pressed="${focus === t.id}">
      <i style="background:${color(t)}"></i><span class="mk-name" title="${esc(t.name)}">${esc(t.owner)}</span>
      <b>${mkt.format(cur)}</b><em>${dlTxt}</em></button>`;
  }).join("");

  box.innerHTML = `
    <div class="mk-top">
      <div class="mk-info">
        <h2 class="mk-title">${esc(mkt.title)}</h2>
        <div class="mk-desc">${esc(mkt.desc)}</div>
      </div>
      <div class="seg mk-mode" role="tablist">${modeButtons}</div>
    </div>
    <div class="mk-body">
      <div class="mk-plot">
        <svg id="mk-svg"></svg>
        <div class="mk-tip" id="mk-tip"></div>
      </div>
      <div class="mk-legend">${legend}</div>
    </div>`;

  box.querySelectorAll(".mk-mode button").forEach((b) => {
    b.onclick = () => {
      S.raceMode = b.dataset.mode;
      drawMarket(d);
      updateRaceTable(d);
    };
  });

  box.querySelectorAll(".mk-row").forEach((b) => {
    b.onclick = () => {
      S.raceFocus = S.raceFocus === +b.dataset.id ? null : +b.dataset.id;
      drawMarket(d);
    };
  });

  const plot = box.querySelector(".mk-plot"), svg = box.querySelector("#mk-svg");
  if (!plot || !svg) return;
  const W = Math.max(260, plot.clientWidth || (box.clientWidth ? box.clientWidth - 32 : 360));
  const H = 270, L = 42, R = 26, T0 = 12, B = 28;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const series = (t) => mkt.series(t);
  const top = Math.max(0.12, ...d.teams.flatMap((t) => series(t)));
  const step = top > 0.6 ? 0.25 : top > 0.3 ? 0.1 : 0.05;
  const max = Math.min(1, Math.ceil(top / step) * step);

  const x = (i) => L + (n < 2 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R));
  const y = (p) => (!mkt.isOrdinal
    ? T0 + (1 - Math.max(0, p) / max) * (H - T0 - B)
    : T0 + ((p - 1) / Math.max(1, T - 1)) * (H - T0 - B));

  let g = "";
  if (!mkt.isOrdinal) {
    for (let v = 0; v <= max + 1e-9; v += step) {
      g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="mk-grid"/><text x="${L - 6}" y="${y(v) + 4}" class="mk-ax" text-anchor="end">${Math.round(v * 100)}%</text>`;
    }
    if (mode === "playoffs" && max >= 0.5) {
      g += `<line x1="${L}" x2="${W - R}" y1="${y(0.5)}" y2="${y(0.5)}" class="mk-cutoff"/><text x="${W - R}" y="${y(0.5) - 4}" class="mk-cutoff-text" text-anchor="end">50% Bubble Cutoff</text>`;
    }
  } else {
    for (let k = 1; k <= T; k++) {
      g += `<line x1="${L}" x2="${W - R}" y1="${y(k)}" y2="${y(k)}" class="mk-grid"/><text x="${L - 6}" y="${y(k) + 4}" class="mk-ax" text-anchor="end">${k}</text>`;
    }
  }

  const every = Math.ceil(n / Math.max(2, Math.floor((W - L - R) / 50)));
  const shown = [];
  for (let i = 0; i < n; i += every) shown.push(i);
  if (shown[shown.length - 1] !== n - 1) {
    if (n - 1 - shown[shown.length - 1] < every * 0.7 && shown.length > 1) {
      shown[shown.length - 1] = n - 1;
    } else {
      shown.push(n - 1);
    }
  }
  shown.forEach((i) => {
    g += `<line x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${H - B}" y2="${H - B + 4}" class="mk-grid"/>
      <text x="${x(i).toFixed(1)}" y="${H - 10}" class="mk-ax" text-anchor="middle">${lbl(d.trail_labels[i])}</text>`;
  });

  const order = [...d.teams].sort((a, b) => (focus === a.id) - (focus === b.id));
  g += order.map((t) => {
    const s = series(t);
    const pts = s.map((p, i) => `${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(" ");
    const dim = focus != null && focus !== t.id, w = focus === t.id ? 3.2 : 1.8;
    const lastY = y(s[n - 1] ?? 0);
    return `<g style="opacity:${dim ? 0.16 : 1}"><polyline points="${pts}" fill="none" stroke="${color(t)}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(n - 1).toFixed(1)}" cy="${lastY.toFixed(1)}" r="${focus === t.id ? 4.5 : 3.2}" fill="${color(t)}"/></g>`;
  }).join("");

  g += `<line id="mk-x" y1="${T0}" y2="${H - B}" class="mk-cross" style="display:none"/>`;
  svg.innerHTML = g;

  const tip = box.querySelector("#mk-tip"), cross = svg.querySelector("#mk-x");
  const show = (ev) => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round(((ev.clientX - r.left - L) / Math.max(1, W - L - R)) * (n - 1))));
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.style.display = "";
    const sorted = [...d.teams].sort((a, b) => (!mkt.isOrdinal ? (series(b)[i] ?? 0) - (series(a)[i] ?? 0) : (series(a)[i] ?? 10) - (series(b)[i] ?? 10))).slice(0, 5);
    const rows = sorted.map((t) => `<div><i style="background:${color(t)}"></i>${esc(t.owner)}<b>${mkt.format(series(t)[i])}</b></div>`).join("");
    const tipLabel = (l) => (l === 0 ? "Preseason" : l === "live" || (typeof l === "string" && l[0] === "d") ? `Week ${d.weeks_done + 1 || 2} (Live)` : `Week ${l}`);
    tip.innerHTML = `<strong>${tipLabel(d.trail_labels[i])}</strong>${rows}`;
    tip.style.display = "block";
    const tw = tip.offsetWidth, px = x(i);
    tip.style.left = `${Math.max(4, Math.min(W - tw - 4, px + 12 > W - tw ? px - tw - 12 : px + 12))}px`;
  };
  const hide = () => { cross.style.display = "none"; tip.style.display = "none"; };
  svg.addEventListener("pointermove", show); svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", hide); svg.addEventListener("pointercancel", hide);
}

function updateRaceTable(d) {
  const wrap = $("#race-table-wrap");
  if (!wrap) return;
  const mode = S.raceMode && MARKETS[S.raceMode] ? S.raceMode : "title";
  const mkt = MARKETS[mode];
  const finish = (t) => (t.rank_p10 === t.rank_p90 ? ordinal(t.rank_med) : `${ordinal(t.rank_p10)} to ${ordinal(t.rank_p90)}`);

  const teams = [...d.teams].sort(mkt.sort);

  wrap.innerHTML = `<table class="sortable">
    <thead>
      <tr>
        <th class="l">Team</th>
        <th class="hide-sm">Record</th>
        <th class="hide-sm">Proj. Wins</th>
        <th class="${mode === "title" ? "mk-col-active" : ""}">Title Odds</th>
        <th class="${mode === "playoffs" ? "mk-col-active" : ""}">Playoffs</th>
        <th class="${mode === "last" ? "mk-col-active" : ""}">Last Place</th>
        <th class="hide-sm ${mode === "finish" ? "mk-col-active" : ""}">Likely Finish</th>
        <th>Trail</th>
      </tr>
    </thead>
    <tbody>
      ${teams.map((t) => {
        const s = mkt.series(t);
        const cellBar = (p, isActive) => isActive
          ? `<div class="rbar"><i style="width:${Math.max(p * 100, p > 0 ? 2 : 0)}%"></i><span>${pctTxt(p)}</span></div>`
          : pctTxt(p);
        return `<tr>
          <td class="l"><b>${esc(t.name)}</b><span class="sub">${esc(t.owner)}<span class="show-sm"> · ${recTxt(t.record)}</span></span>${t.out_names?.length ? `<span class="sub">Out: ${esc(t.out_names.slice(0, 3).join(", "))}${t.out_names.length > 3 ? ` +${t.out_names.length - 3}` : ""}</span>` : ""}</td>
          <td class="hide-sm" data-v="${t.record[0]}">${recTxt(t.record)}</td>
          <td class="hide-sm" data-v="${t.proj_wins}">${t.proj_wins.toFixed(1)}</td>
          <td data-v="${t.p_title ?? 0}" class="${mode === "title" ? "mk-col-active" : ""}">${cellBar(t.p_title ?? 0, mode === "title")}</td>
          <td data-v="${t.p_playoffs ?? 0}" class="${mode === "playoffs" ? "mk-col-active" : ""}">${cellBar(t.p_playoffs ?? 0, mode === "playoffs")}</td>
          <td data-v="${t.p_last ?? 0}" class="${mode === "last" ? "mk-col-active" : ""}">${cellBar(t.p_last ?? 0, mode === "last")}</td>
          <td class="hide-sm ${mode === "finish" ? "mk-col-active" : ""}" data-v="${t.rank_med}">${finish(t)}</td>
          <td class="trail" data-v="${s[s.length - 1] ?? 0}">${spark(s, mkt.isOrdinal)}</td>
        </tr>`;
      }).join("")}
    </tbody>
  </table>`;

  markSortable(wrap);
}

let marketResize;
addEventListener("resize", () => {
  clearTimeout(marketResize);
  marketResize = setTimeout(() => {
    const d = S.race?.seasons?.[S.season];
    if ((S.tab === "season" || S.tab === "standings") && $("#market") && d) {
      drawMarket(d);
    }
  }, 120);
});

function race() {
  const d = S.race?.seasons?.[S.season];
  if (!d) {
    panel().innerHTML = `<h1>${S.season} Projections</h1><div class="sub">Projections cover the current season and recent historical seasons.</div>`;
    return;
  }
  if (!S.raceMode) S.raceMode = "title";

  // Identify market leaders and the 50% playoff bubble cutoff team
  const titleFav = [...d.teams].sort((a, b) => (b.p_title ?? 0) - (a.p_title ?? 0))[0] || d.teams[0];
  const lastFav = [...d.teams].sort((a, b) => (b.p_last ?? 0) - (a.p_last ?? 0))[0] || d.teams[0];
  const topSeedFav = [...d.teams].sort((a, b) => b.proj_wins - a.proj_wins)[0] || d.teams[0];
  const bubbleTeam = [...d.teams].sort((a, b) => Math.abs((a.p_playoffs ?? 0) - 0.5) - Math.abs((b.p_playoffs ?? 0) - 0.5))[0] || d.teams[0];

  panel().innerHTML = `
    <h1>${d.season} Season Projections</h1>
    <div class="sub">${d.complete ? "Final season outcome. Line trails track each team's probability progression week by week." : `Regular season simulated 10,000 times based on category strengths and remaining schedule. ${d.live ? "Current week reflects live matchup win probabilities." : ""}`}</div>

    <div class="mk-summary-grid">
      <div class="mk-stat-card">
        <div class="mk-stat-label">Title Favorite</div>
        <div class="mk-stat-val"><span>${esc(titleFav.owner)}</span> <b>${pctTxt(titleFav.p_title)}</b></div>
        <div class="mk-stat-sub">${esc(titleFav.name)}</div>
      </div>
      <div class="mk-stat-card">
        <div class="mk-stat-label">Playoff Bubble</div>
        <div class="mk-stat-val"><span>${esc(bubbleTeam.owner)}</span> <b>${pctTxt(bubbleTeam.p_playoffs)}</b></div>
        <div class="mk-stat-sub">Rank #${bubbleTeam.rank_med} · 4-team cutoff</div>
      </div>
      <div class="mk-stat-card">
        <div class="mk-stat-label">Last Place Risk</div>
        <div class="mk-stat-val"><span>${esc(lastFav.owner)}</span> <b>${pctTxt(lastFav.p_last)}</b></div>
        <div class="mk-stat-sub">${esc(lastFav.name)}</div>
      </div>
      <div class="mk-stat-card">
        <div class="mk-stat-label">Projected Top Seed</div>
        <div class="mk-stat-val"><span>${esc(topSeedFav.owner)}</span> <b>${topSeedFav.proj_wins.toFixed(1)} W</b></div>
        <div class="mk-stat-sub">${recTxt(topSeedFav.record)} actual record</div>
      </div>
    </div>

    <div class="card market" id="market" style="margin-top:14px"></div>

    <div class="card tbl-wrap" id="race-table-wrap" style="margin-top:14px"></div>
  `;

  S.raceFocus = null;
  drawMarket(d);
  updateRaceTable(d);
}

;
/* Categories: team strength heatmap */
function cats() {
  const d = D();
  const rows = [...d.standings].sort((a, b) => a.power - b.power);
  const color = (z) => {
    const a = Math.min(Math.abs(z) / 2, 1) * 0.55;
    return z >= 0 ? `color-mix(in oklch, var(--heat-good) ${a * 100}%, transparent)` : `color-mix(in oklch, var(--heat-bad) ${a * 80}%, transparent)`;
  };
  panel().innerHTML = `<h1>${d.season} Category Strength</h1>
    <div class="sub">Color shows distance from the league average. Turnovers are flipped: low is good.</div>
    <div class="card tbl-wrap" style="margin-top:12px"><table class="catgrid">
      <tr><th class="l team">Team</th>${d.cats.map((c) => `<th class="c">${c.label}</th>`).join("")}</tr>
      ${rows.map((r) => `<tr><td class="l team"><b>${esc(r.name)}</b><span class="sub">${esc(r.owner_name)}</span></td>${d.cats.map((c) => {
        const x = r.cat_rank[c.id]; const v = r.strength[c.id];
        return `<td class="heat" data-v="${x.z}" style="background:${color(x.z)}">${fmt(v, c.id)}<small>#${x.rank}</small></td>`;
      }).join("")}</tr>`).join("")}
    </table></div>`;
}

function teamsTab() {
  $("#view").innerHTML = subnav("teams", [["categories", "Categories"], ["cheerios", "Red Cheerios"]]);
  ({ categories: cats, cheerios }[subTab("teams", "categories")] || cats)();
}
TABS.teams = teamsTab;
TABS.categories = () => { S.sub.teams = "categories"; go("teams"); };

;
/* Red Cheerios: what each week would have looked like if no starter had missed a game */
function cheerios() {
  const A = S.cheerios?.seasons || {};
  const years = (S.meta?.seasons || []).map(String).sort();
  if (!years.length) { panel().innerHTML = `<div class="empty"><h1>No Red Cheerios Yet</h1><p>This view needs daily rosters, which the nightly refresh collects.</p></div>`; return; }
  if (S.season && years.includes(String(S.season))) S.regYear = String(S.season);
  if (!S.regYear || !years.includes(S.regYear)) S.regYear = years.includes(String(S.meta.current)) ? String(S.meta.current) : years[years.length - 1];
  const a = A[S.regYear];
  if (!a?.teams) {  // only the boot slice (or nothing) is here so far: fetch this season's full file
    if (!cheeriosDone[S.regYear]) {
      loadCheerios(S.regYear).then(() => { if (S.tab === "teams" && subTab("teams", "categories") === "cheerios") render(); });
      panel().innerHTML = `<h1>Red Cheerios</h1><div class="sub">Loading…</div>`;
    } else {
      panel().innerHTML = `<div class="empty"><h1>No Red Cheerios Yet</h1><p>This view needs daily rosters, which the nightly refresh collects.</p></div>`;
    }
    return;
  }
  const rec = (r) => `${r[0]}-${r[1]}${r[2] ? `-${r[2]}` : ""}`;
  const seg = `<div class="toolbar"><div class="seg">${[...years].reverse().map((y) => `<button class="${y === S.regYear ? "on" : ""}" onclick="S.regYear='${y}';cheerios()">${y}</button>`).join("")}</div></div>`;
  panel().innerHTML = `<h1>Red Cheerios</h1>
    <div class="sub">Starters who sat out a game their NBA team played, hurt or resting. Healthy adds each missed game's usual production back and re-scores the week against the opponent's real totals. ${a.complete ? "" : "Includes the week in progress, so it can still change."}</div>${seg}
    <div class="card tbl-wrap" style="margin-top:6px"><table class="sortable">
      <tr><th class="l">Team</th><th>Games Missed</th><th>Wins Lost</th><th>Wins Gifted</th><th>Record</th><th>Healthy</th><th class="l mm-head">Most Missed</th></tr>
      ${a.teams.map((t) => `<tr><td class="l"><b>${esc(t.team)}</b><span class="sub">${esc(t.owner)}</span>${t.most_missed.length ? `<div class="mm mm-phone">${t.most_missed.map((m) => `<span class="mchip" title="${esc(m.name)}">${esc(initialed(m.name))} <b>${m.games}</b></span>`).join("")}</div>` : ""}</td><td>${t.games_missed}</td>
        <td class="${t.wins_lost > 0 ? "pos" : ""}">${t.wins_lost}</td><td>${t.wins_gifted}</td><td data-v="${t.record[0]}">${rec(t.record)}</td><td data-v="${t.healthy_record[0]}">${rec(t.healthy_record)}</td>
        <td class="l mm-cell">${t.most_missed.length ? `<div class="mm">${t.most_missed.map((m) => `<span class="mchip" title="${esc(m.name)}">${esc(initialed(m.name))} <b>${m.games}</b></span>`).join("")}</div>` : '<span class="sub">None</span>'}</td></tr>`).join("")}
    </table></div>
    <div class="sub" style="margin-top:6px">Wins gifted: wins that would have flipped if the opponent had been healthy. Ties count half.</div>
    ${a.ouch.length ? `<h2>Biggest Hits</h2><div class="card tbl-wrap"><table class="sortable">
      <tr><th class="l">When</th><th class="l">Team</th><th class="l">Opponent</th><th>Actual</th><th>Healthy</th><th>Games Missed</th><th class="l">Biggest Absences</th></tr>
      ${a.ouch.map((o) => `<tr><td class="l">${o.season} wk ${o.mp}${o.playoff ? " (playoffs)" : ""}</td><td class="l"><b>${esc(o.team)}</b></td><td class="l">${esc(o.opp)}</td><td>${o.actual}</td><td>${o.healthy}</td><td>${o.games}</td><td class="l sub">${o.players.map(esc).join(", ")}</td></tr>`).join("")}
    </table></div>` : ""}
    ${a.players.length ? `<h2>Most Starter Games Missed</h2><div class="card tbl-wrap"><table class="sortable">
      <tr><th class="l">Player</th><th class="l">Team</th><th>Games Missed</th><th class="l">Hurts Most In</th></tr>
      ${a.players.map((p) => `<tr><td class="l"><b>${esc(p.name)}</b></td><td class="l">${esc(p.team)}</td><td>${p.games}</td><td class="l">${p.hits.map((h) => h.lost ? `${h.cat} −${h.lost}` : h.cat).join(", ")}</td></tr>`).join("")}
    </table></div>` : ""}`;
}
TABS.cheerios = () => { S.sub.teams = "cheerios"; go("teams"); };

;
/* Trade Machine: 15-tier letter grading, probabilistic 9-cat simulation,
   replacement-level roster modeling, deterministic classifications, and trade receipts. */

const CAT_IDS = [0, 6, 3, 2, 1, 17, 19, 20, 11];
const CAT_LABELS = { 0: "PTS", 6: "REB", 3: "AST", 2: "STL", 1: "BLK", 17: "3PM", 19: "FG%", 20: "FT%", 11: "TO" };
const STAT_KEYS = { 0: "pts", 6: "reb", 3: "ast", 2: "stl", 1: "blk", 17: "tpm", 11: "to" };
const GP_WEEK = 3.25;

const GRADES = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-", "F+", "F", "F-"];

const GRADE_THRESHOLDS = [
  ["A+", 0.80],
  ["A",  0.60],
  ["A-", 0.45],
  ["B+", 0.32],
  ["B",  0.20],
  ["B-", 0.10],
  ["C+", 0.04],
  ["C", -0.03],
  ["C-", -0.09],
  ["D+", -0.19],
  ["D", -0.31],
  ["D-", -0.44],
  ["F+", -0.59],
  ["F", -0.79],
  ["F-", -Infinity]
];


const CAT_SIGMAS = {
  0: 75.0, 6: 30.0, 3: 28.0, 2: 9.0, 1: 8.5,
  17: 16.0, 19: 0.055, 20: 0.085, 11: 12.5
};

const DEFAULT_REPLACEMENT = {
  pts: 8.5, reb: 5.2, ast: 2.4, stl: 0.85, blk: 0.8,
  tpm: 0.7, fg_pct: 0.465, ft_pct: 0.680, to: 1.5,
  fgm: 3.3, fga: 7.1, ftm: 1.2, fta: 1.8
};

function scoreToGrade(score) {
  for (const [grade, thresh] of GRADE_THRESHOLDS) {
    if (score >= thresh) return grade;
  }
  return "F-";
}

function gradeClass(grade) {
  if (!grade) return "grade-c";
  const letter = grade.charAt(0).toLowerCase();
  return `grade-${letter}`;
}

// Polyfill Math.erf if needed
if (!Math.erf) {
  Math.erf = function(x) {
    const sign = x >= 0 ? 1 : -1;
    x = Math.abs(x);
    const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
    const t = 1.0 / (1.0 + p * x);
    const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
    return sign * y;
  };
}

function normCdf(z) {
  return 0.5 * (1.0 + Math.erf(z / Math.SQRT2));
}

function getReplacementPlayer(rosters) {
  if (!rosters) return DEFAULT_REPLACEMENT;
  const bottom = [];
  for (const teamPlayers of Object.values(rosters)) {
    if (teamPlayers && teamPlayers.length) {
      const sorted = [...teamPlayers].sort((a, b) => (a.pts || 0) - (b.pts || 0));
      bottom.push(...sorted.slice(0, 3));
    }
  }
  if (bottom.length < 10) return DEFAULT_REPLACEMENT;
  const rep = {};
  for (const k of ["pts", "reb", "ast", "stl", "blk", "tpm", "fg_pct", "ft_pct", "to", "fgm", "fga", "ftm", "fta"]) {
    rep[k] = +(bottom.reduce((sum, p) => sum + (p[k] || 0), 0) / bottom.length).toFixed(3);
  }
  return rep;
}

function simulateExpectedCatsWon(teamId, teamStrength, allTeams) {
  const opponents = allTeams.filter((t) => t.id !== teamId);
  if (!opponents.length) return 4.5;
  let total = 0.0;
  for (const opp of opponents) {
    const oppStr = opp.strength || {};
    for (const cid of CAT_IDS) {
      const vT = teamStrength[cid] || 0;
      const vO = oppStr[cid] || 0;
      const diff = cid === 11 ? (vO - vT) : (vT - vO);
      const sigma = CAT_SIGMAS[cid] || 20.0;
      total += normCdf(diff / sigma);
    }
  }
  return +(total / opponents.length).toFixed(3);
}

function tradeSelections(teamAId, teamBId, pAIds, pBIds) {
  // pAIds are the players Team A acquired, pBIds the players Team B acquired.
  // Before the trade takes effect, the acquired players still sit on the
  // sending rosters, so A sends pBIds and B sends pAIds. Once it takes
  // effect they have flipped teams, and the loadable simulation is the
  // reverse fixture: A sends the players it acquired. Pick whichever
  // orientation matches the current rosters, so loading a completed trade
  // never silently selects nobody.
  const onA = new Set((S.rosters?.[String(teamAId)] || []).map((p) => p.id));
  const preEffect = (pBIds || []).some((id) => onA.has(id));
  const postEffect = (pAIds || []).some((id) => onA.has(id));
  if (preEffect || !postEffect) {
    return { sendA: new Set(pBIds || []), sendB: new Set(pAIds || []) };
  }
  return { sendA: new Set(pAIds || []), sendB: new Set(pBIds || []) };
}

function initTradeState(teams) {
  if (!S.trade) S.trade = {};
  const ids = teams.map((t) => t.id);
  if (!S.trade.teamA || !ids.includes(S.trade.teamA)) S.trade.teamA = ids[0];
  if (!S.trade.teamB || !ids.includes(S.trade.teamB) || S.trade.teamB === S.trade.teamA) {
    S.trade.teamB = ids.find((id) => id !== S.trade.teamA) || ids[1];
  }
  if (!S.trade.sendA) S.trade.sendA = new Set();
  if (!S.trade.sendB) S.trade.sendB = new Set();

  if (!S.trade.initialized && S.trades?.completed?.length) {
    const trId = S.initQuery?.get("trade");
    if (trId) {
      const match = S.trades.completed.find((t) => t.id === trId);
      if (match) {
        S.trade.teamA = match.team_a.id;
        S.trade.teamB = match.team_b.id;
        const sel = tradeSelections(match.team_a.id, match.team_b.id,
          match.players_a.map((p) => p.id), match.players_b.map((p) => p.id));
        S.trade.sendA = sel.sendA;
        S.trade.sendB = sel.sendB;
      }
    }
    S.trade.initialized = true;
  }
}

function machineView() {
  const d = D();
  const teams = [...d.standings].sort((a, b) => a.name.localeCompare(b.name));
  initTradeState(teams);
  const rosters = S.rosters || {};

  const tA = d.teams[S.trade.teamA] || teams[0];
  const tB = d.teams[S.trade.teamB] || teams[1];
  const rA = rosters[String(tA.id)] || [];
  const rB = rosters[String(tB.id)] || [];

  const teamSelect = (id, cur, otherId, onchange) => `
    <select onchange="${onchange}(+this.value)">
      ${teams.map((t) => `<option value="${t.id}" ${t.id === cur ? "selected" : ""} ${t.id === otherId ? "disabled" : ""}>${esc(t.name)} (${esc(t.owner_name)})</option>`).join("")}
    </select>`;

  const playerRow = (p, teamKey) => {
    const isChecked = S.trade[teamKey].has(p.id);
    return `<label class="tr-player${isChecked ? " on" : ""}">
      <input type="checkbox" ${isChecked ? "checked" : ""} onchange="toggleTradePlayer('${teamKey}', ${p.id})">
      <span class="tr-pos">${p.pos || "UTIL"}</span>
      <span class="tr-name"><b>${esc(p.name)}</b>${p.inj ? ` <span class="inj">${p.inj}</span>` : ""}</span>
      <span class="tr-stat">${(p.pts || 0).toFixed(0)}p · ${(p.reb || 0).toFixed(0)}r · ${(p.ast || 0).toFixed(0)}a</span>
    </label>`;
  };

  const selA = rA.filter((p) => S.trade.sendA.has(p.id));
  const selB = rB.filter((p) => S.trade.sendB.has(p.id));
  const hasSelection = selA.length > 0 || selB.length > 0;

  $("#trade-view").innerHTML = `
    ${promptCard(S.trades?.completed || [], true)}
    <div class="trade-cols" style="margin-top:14px">
      <div class="card tr-side">
        <div class="tr-head">
          <label class="tr-label">Team A ${teamSelect(tA.id, tA.id, tB.id, "setTradeA")}</label>
          <span class="pill">${selA.length} selected</span>
        </div>
        <div class="tr-list">${rA.length ? rA.map((p) => playerRow(p, "sendA")).join("") : '<div class="sub" style="padding:12px">No roster data available.</div>'}</div>
      </div>
      <div class="card tr-side">
        <div class="tr-head">
          <label class="tr-label">Team B ${teamSelect(tB.id, tB.id, tA.id, "setTradeB")}</label>
          <span class="pill">${selB.length} selected</span>
        </div>
        <div class="tr-list">${rB.length ? rB.map((p) => playerRow(p, "sendB")).join("") : '<div class="sub" style="padding:12px">No roster data available.</div>'}</div>
      </div>
    </div>
    ${hasSelection ? renderTradeImpact(tA, tB, selA, selB, d, rosters) : `
      <div class="card empty" style="margin-top:14px">
        <h3>Select Players to Simulate</h3>
        <p class="sub">Choose players on one or both sides. Replaying a completed trade here uses current rosters, so the simulated grade can differ from the frozen receipt.</p>
      </div>`}`;
}

window.setTradeA = (id) => {
  S.trade.teamA = id;
  S.trade.sendA.clear();
  machineView();
};

window.setTradeB = (id) => {
  S.trade.teamB = id;
  S.trade.sendB.clear();
  machineView();
};

window.toggleTradePlayer = (teamKey, pid) => {
  if (S.trade[teamKey].has(pid)) S.trade[teamKey].delete(pid);
  else S.trade[teamKey].add(pid);
  machineView();
};

window.loadTradeInMachine = (teamAId, teamBId, pAIds, pBIds) => {
  if (!S.trade) S.trade = {};
  S.trade.teamA = teamAId;
  S.trade.teamB = teamBId;
  const sel = tradeSelections(teamAId, teamBId, pAIds, pBIds);
  S.trade.sendA = sel.sendA;
  S.trade.sendB = sel.sendB;
  S.tradeView = "machine";
  if (S.tab === "matchups" && subTab("matchups", "scoreboard") === "trades") tradesTab();
  else { setSub("matchups", "trades"); go("matchups"); }
  window.scrollTo(0, 0);
};

function renderTradeImpact(tA, tB, selA, selB, d, rosters) {
  const rep = getReplacementPlayer(rosters);
  const nA = selA.length;
  const nB = selB.length;
  const vacA = nA - nB; // Positive: A freed spots and gains replacement waiver production
  const vacB = nB - nA; // Positive: B freed spots

  const deltasA = {};
  const deltasB = {};

  for (const cid of [0, 6, 3, 2, 1, 17, 11]) {
    const key = STAT_KEYS[cid];
    let inValA = selB.reduce((sum, p) => sum + (p[key] || 0), 0);
    let outValA = selA.reduce((sum, p) => sum + (p[key] || 0), 0);

    if (vacA > 0) inValA += vacA * (rep[key] || 0);
    else if (vacA < 0) outValA += Math.abs(vacA) * (rep[key] || 0);

    deltasA[cid] = (inValA - outValA) * GP_WEEK;
    deltasB[cid] = -deltasA[cid];
  }

  // Volume-weighted percentages
  const sumStat = (list, key) => list.reduce((sum, p) => sum + (p[key] || 0), 0);

  let fgmInA = sumStat(selB, "fgm");
  let fgaInA = sumStat(selB, "fga");
  let fgmOutA = sumStat(selA, "fgm");
  let fgaOutA = sumStat(selA, "fga");

  let ftmInA = sumStat(selB, "ftm");
  let ftaInA = sumStat(selB, "fta");
  let ftmOutA = sumStat(selA, "ftm");
  let ftaOutA = sumStat(selA, "fta");

  if (vacA > 0) {
    fgmInA += vacA * rep.fgm; fgaInA += vacA * rep.fga;
    ftmInA += vacA * rep.ftm; ftaInA += vacA * rep.fta;
  } else if (vacA < 0) {
    fgmOutA += Math.abs(vacA) * rep.fgm; fgaOutA += Math.abs(vacA) * rep.fga;
    ftmOutA += Math.abs(vacA) * rep.ftm; ftaOutA += Math.abs(vacA) * rep.fta;
  }

  const netFgmA = (fgmInA - fgmOutA) * GP_WEEK;
  const netFgaA = (fgaInA - fgaOutA) * GP_WEEK;
  const baseFga = 300.0;
  const baseFgm = baseFga * 0.465;
  deltasA[19] = (baseFgm + netFgmA) / Math.max(1.0, baseFga + netFgaA) - 0.465;
  deltasB[19] = -deltasA[19];

  const netFtmA = (ftmInA - ftmOutA) * GP_WEEK;
  const netFtaA = (ftaInA - ftaOutA) * GP_WEEK;
  const baseFta = 90.0;
  const baseFtm = baseFta * 0.770;
  deltasA[20] = (baseFtm + netFtmA) / Math.max(1.0, baseFta + netFtaA) - 0.770;
  deltasB[20] = -deltasA[20];

  // Opponents simulation
  const allTeams = d.standings.map((t) => ({
    id: t.id,
    name: t.name,
    strength: t.strength || {}
  }));

  const currentA = d.standings.find((t) => t.id === tA.id);
  const currentB = d.standings.find((t) => t.id === tB.id);

  const baseStrA = { ...(currentA?.strength || {}) };
  const baseStrB = { ...(currentB?.strength || {}) };
  const postStrA = { ...baseStrA };
  const postStrB = { ...baseStrB };

  for (const cid of CAT_IDS) {
    postStrA[cid] = (baseStrA[cid] || 0) + deltasA[cid];
    postStrB[cid] = (baseStrB[cid] || 0) + deltasB[cid];
  }

  const xPreA = simulateExpectedCatsWon(tA.id, baseStrA, allTeams);
  const xPostA = simulateExpectedCatsWon(tA.id, postStrA, allTeams);
  const deltaXA = +(xPostA - xPreA).toFixed(3);

  const xPreB = simulateExpectedCatsWon(tB.id, baseStrB, allTeams);
  const xPostB = simulateExpectedCatsWon(tB.id, postStrB, allTeams);
  const deltaXB = +(xPostB - xPreB).toFixed(3);

  const gradeA = scoreToGrade(deltaXA);
  const gradeB = scoreToGrade(deltaXB);

  // Determine overall outcome
  const diff = +(deltaXA - deltaXB).toFixed(3);
  const absDiff = Math.abs(diff);
  let outcome = "fair_trade";
  let outcomeLabel = "Fair Trade";
  let winner = null;
  let marginStr = "Even balance (within 0.1 cats/wk)";
  let verdictReason = "A balanced exchange with negligible net shift across weekly matchups.";

  if (deltaXA >= 0.12 && deltaXB >= 0.12) {
    outcome = "win_win";
    outcomeLabel = "Win-Win";
    marginStr = `Mutual upgrade (+${deltaXA.toFixed(2)} / +${deltaXB.toFixed(2)} cats/wk)`;
    verdictReason = "Both front offices addressed complementary category needs and improved expected weekly win rates.";
  } else if (deltaXA <= -0.12 && deltaXB <= -0.12) {
    outcome = "lose_lose";
    outcomeLabel = "Lose-Lose";
    marginStr = `Mutual regression (${deltaXA.toFixed(2)} / ${deltaXB.toFixed(2)} cats/wk)`;
    verdictReason = "Both rosters surrendered critical strengths without receiving adequate compensating value.";
  } else if (absDiff >= 0.40) {
    outcome = "clear_win";
    outcomeLabel = "Clear Win";
    winner = deltaXA > deltaXB ? tA : tB;
    marginStr = `+${absDiff.toFixed(2)} cats/wk advantage`;
    verdictReason = `${winner.name} captured decisive category equity while limiting return concessions.`;
  } else if (absDiff >= 0.14) {
    outcome = "slight_edge";
    outcomeLabel = "Slight Edge";
    winner = deltaXA > deltaXB ? tA : tB;
    marginStr = `+${absDiff.toFixed(2)} cats/wk lean`;
    verdictReason = `${winner.name} extracted a modest category edge in an otherwise competitive exchange.`;
  } else if (absDiff < 0.04) {
    outcome = "too_close_to_call";
    outcomeLabel = "Too Close to Call";
    marginStr = "Dead heat (split advantage)";
    verdictReason = "Marginal category shifts are too evenly matched to declare a definitive winner.";
  }

  // Classification heuristics
  let clsName = "Clean Business";
  let clsHeadline = "Fair and square: an equitable exchange with negligible net shift.";
  let clsRoast = "As balanced as a laboratory scale. Neither manager was fleeced, neither manager gloats, and the standings will barely flinch.";
  const clsTags = [];

  const allPlayers = [...selA, ...selB];
  const hasStar = allPlayers.some((p) => (p.pts || 0) >= 24 || ((p.pts || 0) >= 20 && (p.ast || 0) >= 6));
  const hasInj = allPlayers.some((p) => p.inj);
  const isImbalanced = Math.abs(nA - nB) > 0;

  if (outcome === "clear_win" && absDiff >= 0.70) {
    clsName = "Highway Robbery";
    clsHeadline = `Highway robbery: ${winner.name} extracted a lopsided heist.`;
    clsRoast = `The league office has questions, the commissioner is sweating, and the group chat is drafting grievance petitions.`;
    clsTags.push("Lopsided", "Fleece Alert");
  } else if (allPlayers.length >= 4 && hasStar) {
    clsName = "The Group Chat Is Going to Be Loud";
    clsHeadline = "Earthquake on the wire: the group chat is going to be loud.";
    clsRoast = "Mute your notifications immediately. A franchise-altering blockbuster just landed, and the hot takes will take days to cool off.";
    clsTags.push("Blockbuster", "Mega-Deal");
  } else if (outcome === "win_win") {
    clsName = "Win-Win";
    clsHeadline = "Two front offices cooking: a rare mutually beneficial deal.";
    clsRoast = "No fleece, no panic. Both managers identified acute roster deficiencies and negotiated like seasoned basketball executives.";
    clsTags.push("Mutual Upgrade", "Roster Fit");
  } else if (isImbalanced && Math.abs(nA - nB) >= 1) {
    clsName = "The 2-for-1 Tax";
    clsHeadline = "Consolidation masterclass: quality traded for quantity.";
    clsRoast = "Never underestimate the roster-spot tax. Unlocking waiver flexibility and consolidating points of attack changes the math.";
    clsTags.push(`${Math.max(nA, nB)}-for-${Math.min(nA, nB)}`, "Depth Math");
  } else if (hasInj) {
    clsName = "Injury Roulette";
    clsHeadline = "The medical staff is sweating: high-stakes health gamble.";
    clsRoast = "Trading for active injury designations is fantasy parkour. If the joints hold up, it looks genius; if not, disasterclass.";
    clsTags.push("Injury Risk", "Volatility");
  } else if (outcome === "clear_win") {
    clsName = "Front Office Masterstroke";
    clsHeadline = `Front office masterstroke: ${winner.name} won the margins.`;
    clsRoast = `A clean, decisive negotiation win without triggering a league veto referendum.`;
    clsTags.push("Edge", "Decisive");
  }

  // Identify category gains / concessions
  const gainedCatsA = [];
  const lostCatsA = [];
  for (const cid of CAT_IDS) {
    const val = deltasA[cid];
    const isGood = cid === 11 ? val < 0 : val > 0;
    const thresh = (cid === 19 || cid === 20) ? 0.002 : 0.4;
    if (isGood && Math.abs(val) > thresh) gainedCatsA.push(CAT_LABELS[cid]);
    else if (!isGood && Math.abs(val) > thresh) lostCatsA.push(CAT_LABELS[cid]);
  }

  const rankShift = (cid, teamId, delta) => {
    const isRev = cid === 11;
    const scores = d.standings.map((t) => {
      let val = t.strength?.[cid] || 0;
      if (t.id === teamId) val += delta;
      return { id: t.id, val };
    });
    scores.sort((a, b) => (isRev ? a.val - b.val : b.val - a.val));
    const newRank = scores.findIndex((s) => s.id === teamId) + 1;
    const oldRank = (d.standings.find((t) => t.id === teamId)?.cat_rank?.[cid]?.rank) || 5;
    return { oldRank, newRank, shift: oldRank - newRank };
  };

  const fmtDelta = (cid, v) => {
    if (cid === 19 || cid === 20) {
      const s = (v * 100).toFixed(1);
      return v > 0 ? `+${s}%` : `${s}%`;
    }
    const s = v.toFixed(1);
    return v > 0 ? `+${s}` : s;
  };

  const rows = CAT_IDS.map((cid) => {
    const dA = deltasA[cid];
    const dB = deltasB[cid];
    const rA = rankShift(cid, tA.id, dA);
    const rB = rankShift(cid, tB.id, dB);
    const isRev = cid === 11;
    const goodA = isRev ? dA < 0 : dA > 0;
    const goodB = isRev ? dB < 0 : dB > 0;

    const rankPill = (r) => {
      if (r.shift === 0) return `<span class="rk-badge">#${r.newRank}</span>`;
      const up = r.shift > 0;
      return `<span class="rk-badge ${up ? "pos" : "neg"}">${up ? `▲` : `▼`} #${r.newRank}</span>`;
    };

    return `<div class="tr-cat-row">
      <div class="v-left">
        ${rankPill(rA)}
        <b class="${goodA ? "pos" : Math.abs(dA) < 0.0001 ? "" : "neg"}">${fmtDelta(cid, dA)}</b>
      </div>
      <div class="tr-cat-mid">
        <i class="tr-dot ${goodA ? "on" : ""}"></i>
        <span class="pill">${CAT_LABELS[cid]}</span>
        <i class="tr-dot ${goodB ? "on" : ""}"></i>
      </div>
      <div class="v-right">
        <b class="${goodB ? "pos" : Math.abs(dB) < 0.0001 ? "" : "neg"}">${fmtDelta(cid, dB)}</b>
        ${rankPill(rB)}
      </div>
    </div>`;
  }).join("");

  return `
    ${vacA !== 0 ? `
      <div class="receipt-waiver-notice" style="margin-top:14px">
        <span>ℹ️</span>
        <div>
          <b>${Math.max(nA, nB)}-for-${Math.min(nA, nB)} Deal Structure:</b>
          ${vacA > 0 ? `${esc(tA.name)} frees up ${vacA} roster spot${vacA > 1 ? "s" : ""} (adds waiver baseline: ${(rep.pts * vacA).toFixed(1)}p / ${(rep.reb * vacA).toFixed(1)}r). ${esc(tB.name)} absorbs drop cost.` : `${esc(tB.name)} frees up ${vacB} roster spot${vacB > 1 ? "s" : ""} (adds waiver baseline). ${esc(tA.name)} absorbs drop cost.`}
        </div>
      </div>` : ""}

    <div class="trade-receipt" style="margin-top:14px">
      <div class="receipt-top">
        <div class="receipt-meta">
          <span class="outcome-pill ${outcome}">${esc(outcomeLabel)}</span>
          <b>${esc(clsName)}</b>
          ${clsTags.map((tag) => `<span class="pill">${esc(tag)}</span>`).join(" ")}
        </div>
        <span class="pill" style="color:var(--color-ink)">${marginStr}</span>
      </div>

      <div class="receipt-quote-box">
        <div class="receipt-roast">${esc(clsRoast)}</div>
      </div>

      <div class="receipt-sides">
        <div class="receipt-mgr-card">
          <div class="receipt-mgr-head">
            <div class="receipt-mgr-info">
              <span class="receipt-mgr-name">${esc(tA.name)}</span>
              <span class="receipt-mgr-owner">${esc(tA.owner_name || "")}</span>
            </div>
            <span class="grade-badge lg ${gradeClass(gradeA)}">${gradeA}</span>
          </div>
          <div style="font-size:12px;color:var(--color-ink);display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:4px">
            <span>Weekly Net: <b>${deltaXA > 0 ? `+${deltaXA.toFixed(2)}` : deltaXA.toFixed(2)} cats/wk</b></span>
            <span>Confidence: <b>${hasInj ? "Medium" : "High"}</b></span>
          </div>
          <div style="font-size:11.5px;color:var(--color-ink-2);margin-top:4px">
            <b>Key Gains:</b> ${gainedCatsA.length ? gainedCatsA.slice(0, 3).join(", ") : "None notable"}
          </div>
          <div style="font-size:11.5px;color:var(--muted)">
            <b>Concessions:</b> ${lostCatsA.length ? lostCatsA.slice(0, 3).join(", ") : "None notable"}
          </div>
        </div>

        <div class="receipt-mgr-card">
          <div class="receipt-mgr-head">
            <div class="receipt-mgr-info">
              <span class="receipt-mgr-name">${esc(tB.name)}</span>
              <span class="receipt-mgr-owner">${esc(tB.owner_name || "")}</span>
            </div>
            <span class="grade-badge lg ${gradeClass(gradeB)}">${gradeB}</span>
          </div>
          <div style="font-size:12px;color:var(--color-ink);display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:4px">
            <span>Weekly Net: <b>${deltaXB > 0 ? `+${deltaXB.toFixed(2)}` : deltaXB.toFixed(2)} cats/wk</b></span>
            <span>Confidence: <b>${hasInj ? "Medium" : "High"}</b></span>
          </div>
          <div style="font-size:11.5px;color:var(--color-ink-2);margin-top:4px">
            <b>Key Gains:</b> ${lostCatsA.length ? lostCatsA.slice(0, 3).join(", ") : "None notable"}
          </div>
          <div style="font-size:11.5px;color:var(--muted)">
            <b>Concessions:</b> ${gainedCatsA.length ? gainedCatsA.slice(0, 3).join(", ") : "None notable"}
          </div>
        </div>
      </div>
    </div>

    <div class="tr-cats">${rows}</div>`;
}

/* ---------- The Trades tab: a feed-first Log in front of the Trade Machine ---------- */

function tradesTab() {
  if (!S.trades) {  // sub-nav clicks render directly; pull the lazy files if prewarm has not
    panel().innerHTML = `<h1>Trades</h1><div class="sub">Loading the log…</div>`;
    Promise.all([loadLazy("trades"), loadLazy("rosters")]).then(() => {
      if (S.tab === "matchups" && subTab("matchups", "scoreboard") === "trades") tradesTab();
    });
    return;
  }
  if (S.tradeView == null) S.tradeView = S.initQuery?.get("trade") ? "machine" : "log";
  const n = (S.trades?.completed || []).length;
  panel().innerHTML = `<h1>Trades</h1>
    <div class="sub">Grades, receipts and what-ifs.</div>
    <div class="toolbar"><div class="seg">
      <button class="${S.tradeView === "log" ? "on" : ""}" onclick="setTradeView('log')">Log (${n})</button>
      <button class="${S.tradeView === "machine" ? "on" : ""}" onclick="setTradeView('machine')">Trade Machine</button>
    </div></div>
    <div id="trade-view"></div>`;
  if (S.tradeView === "machine") machineView();
  else logView();
}
window.setTradeView = (v) => { S.tradeView = v; tradesTab(); };

const TRADE_PROMPTS = [
  "Try a two-for-one: package two starters for one star.",
  "Can you improve your weakest category in one deal?",
  "Shop your best bench player while his value is high.",
  "Target the team that needs your surplus most.",
  "Price a star-for-depth swap with a contender.",
  "Trade from your strongest category, not your favorite player.",
  "Build a three-player package and watch the grades move.",
  "Find the owner whose worst category is your best one.",
];

const tradeDateLabel = (ms) => (ms ? new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const tradeEdge = (t) => (t.verdict && t.verdict.net_delta != null
  ? t.verdict.net_delta
  : Math.abs((t.grade_a?.score || 0) - (t.grade_b?.score || 0)));
const gradeRank = (g) => { const i = GRADES.indexOf(g); return i < 0 ? GRADES.length : i; };

function dealsState() {
  if (!S.deals) S.deals = { owner: "", sort: "newest", open: undefined, chip: null, mini: {} };
  return S.deals;
}

/* The newest completed trade, when the data's own clock says it landed inside
   the last day (the same tradeNews() signal that dots the Trades tab). */
function freshTrade() {
  if (!tradeNews()) return null;
  const completed = S.trades?.completed || [];
  if (!completed.length) return null;
  return completed.reduce((a, b) => ((b.date || 0) > (a.date || 0) ? b : a));
}

/* What the accordion shows after a filter or sort change: everything closes,
   except a fresh trade that still sits on top of the Newest sort. */
function autoOpenId() {
  const st = dealsState();
  if (st.sort !== "newest") return null;
  const fresh = freshTrade();
  if (!fresh) return null;
  if (st.owner && fresh.team_a.owner !== st.owner && fresh.team_b.owner !== st.owner) return null;
  return fresh.id;
}

function seasonSnapshot(completed) {
  const counts = {};
  for (const t of completed) {
    for (const o of [t.team_a.owner, t.team_b.owner]) if (o) counts[o] = (counts[o] || 0) + 1;
  }
  const active = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;
  const edgeT = [...completed].sort((a, b) => tradeEdge(b) - tradeEdge(a) || (b.date || 0) - (a.date || 0))[0] || null;
  let best = null;
  for (const t of completed) {
    for (const [g, side] of [[t.grade_a, t.team_a], [t.grade_b, t.team_b]]) {
      if (g?.grade && (!best || gradeRank(g.grade) < gradeRank(best.grade))) {
        best = { grade: g.grade, owner: side.owner, name: side.name, id: t.id };
      }
    }
  }
  return { active, edgeT, best };
}

function logView() {
  const el = $("#trade-view");
  const st = dealsState();
  const completed = [...(S.trades?.completed || [])];
  if (!completed.length) {
    el.innerHTML = `<div class="card empty" style="margin-top:10px">
      <h3>No completed trades yet</h3>
      <p class="sub">When a deal gets done, its receipt lands here.</p>
    </div>`;
    return;
  }
  if (st.open === undefined) st.open = autoOpenId();
  el.innerHTML = `
    ${browserControls(completed)}
    ${st.chip ? `<div class="filter-chip-row"><span class="filter-chip">Filtered by: ${esc(st.chip)} <button onclick="clearDealsChip()" aria-label="Clear filter">×</button></span></div>` : ""}
    <div id="deals-list">${browserList(completed)}</div>
    <div class="feed-prompt-link" onclick="setTradeView('machine')" role="button" tabindex="0">Need an idea? Try this week's prompt →</div>
    <h2 style="margin-top:22px">Season snapshot</h2>
    ${snapshotTiles(completed)}`;
  if (st.scrollTo) {
    const target = document.getElementById("receipt-" + st.scrollTo);
    st.scrollTo = null;
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/* Collapsed feed card: pills, both owners with grades and gets, the full roast.
   The grades and the joke are the hook, so nothing here waits for a tap. */
function feedHead(t, isNew) {
  const v = t.verdict || {};
  const cls = v.classification || {};
  const ga = t.grade_a || {};
  const gb = t.grade_b || {};
  const open = dealsState().open === t.id;
  const side = (team, g, players) => `
    <div class="tc-side">
      <div class="tc-side-top"><b>${esc(team.owner || team.name)}</b><span class="grade-badge sm ${gradeClass(g.grade)}">${g.grade || "C"}</span></div>
      <div class="tc-gets">Gets: ${esc(players.map((p) => p.name).join(", "))}</div>
    </div>`;
  return `<div class="tc-head tc-click" onclick="toggleReceipt('${t.id}')" role="button" tabindex="0">
    <div class="tc-line">
      <span class="pill">Week ${t.mp}</span>
      <span class="outcome-pill ${v.outcome || "fair_trade"}">${esc(v.outcome_label || "Fair Trade")}</span>
      <span class="pill">${esc(cls.name || "Trade")}</span>
      ${isNew ? `<span class="pill pill-new">NEW</span>` : ""}
      <span class="tc-date">${tradeDateLabel(t.date)}</span>
      <span class="tc-chev">${open ? "▴" : "▾"}</span>
    </div>
    <div class="tc-match">
      ${side(t.team_a, ga, t.players_a)}
      ${side(t.team_b, gb, t.players_b)}
    </div>
    ${cls.roast ? `<div class="tc-roast">${esc(cls.roast)}</div>` : ""}
  </div>`;
}

function snapshotTiles(completed) {
  const { active, edgeT, best } = seasonSnapshot(completed);
  const tile = (label, value, sub, kind) => `<button class="snap-tile" onclick="dealsTile('${kind}')"><span class="snap-label">${label}</span><span class="snap-value">${value}</span><span class="snap-sub">${sub}</span></button>`;
  return `<div class="snap-grid">
    ${tile("Deals this season", String(completed.length), "All receipts", "all")}
    ${active ? tile("Most active", esc(active[0]), `${active[1]} deal${active[1] === 1 ? "" : "s"} so far`, "active") : ""}
    ${edgeT ? tile("Biggest edge on trade day", esc(edgeT.margin || ""), `${esc(edgeT.team_a.owner || "")} and ${esc(edgeT.team_b.owner || "")}, Week ${edgeT.mp}`, "edge") : ""}
    ${best ? tile("Highest-graded side", esc(best.grade), `${esc(best.owner || "")}, ${esc(best.name)}`, "grade") : ""}
  </div>`;
}

window.dealsTile = (kind) => {
  const st = dealsState();
  const completed = S.trades?.completed || [];
  const { active, edgeT, best } = seasonSnapshot(completed);
  st.chip = null;
  if (kind === "all") { st.owner = ""; st.sort = "newest"; st.open = autoOpenId(); }
  else if (kind === "active" && active) { st.owner = active[0]; st.chip = `Most active: ${active[0]}`; st.open = autoOpenId(); }
  else if (kind === "edge" && edgeT) { st.owner = ""; st.sort = "edge"; st.open = edgeT.id; st.chip = "Biggest edge"; }
  else if (kind === "grade" && best) { st.owner = ""; st.sort = "grade"; st.open = best.id; st.chip = "Highest-graded side"; }
  logView();
  document.getElementById("deals-list")?.scrollIntoView({ block: "start" });
};

window.clearDealsChip = () => {
  const st = dealsState();
  st.chip = null;
  st.owner = "";
  st.sort = "newest";
  st.open = autoOpenId();
  logView();
};

function promptCard(completed, inMachine) {
  const week = S.live?.mp || Math.max(...completed.map((t) => t.mp || 0), 1);
  const prompt = TRADE_PROMPTS[week % TRADE_PROMPTS.length];
  return `<div class="card trade-prompt">
    <div><div class="lab">This week's trade prompt</div><div class="prompt-text">${esc(prompt)}</div></div>
    ${inMachine ? "" : `<button class="pill pill-btn" onclick="setTradeView('machine')">Open the Trade Machine →</button>`}
  </div>`;
}

function browserControls(completed) {
  const st = dealsState();
  const owners = [...new Set(completed.flatMap((t) => [t.team_a.owner, t.team_b.owner]).filter(Boolean))].sort();
  return `<div class="deals-controls">
    <label>Owner <select onchange="setDealsOwner(this.value)" aria-label="Filter receipts by owner">
      <option value="">All owners</option>
      ${owners.map((o) => `<option value="${esc(o)}" ${st.owner === o ? "selected" : ""}>${esc(o)}</option>`).join("")}
    </select></label>
    <label>Sort <select onchange="setDealsSort(this.value)" aria-label="Sort receipts">
      ${[["newest", "Newest"], ["edge", "Biggest edge"], ["grade", "Best grade"]].map(([k, l]) => `<option value="${k}" ${st.sort === k ? "selected" : ""}>${l}</option>`).join("")}
    </select></label>
  </div>`;
}

function browserList(completed) {
  const st = dealsState();
  const fresh = freshTrade();
  const byDate = (a, b) => (b.date || 0) - (a.date || 0);
  const list = completed.filter((t) => !st.owner || t.team_a.owner === st.owner || t.team_b.owner === st.owner);
  if (st.sort === "edge") list.sort((a, b) => tradeEdge(b) - tradeEdge(a) || byDate(a, b));
  else if (st.sort === "grade") {
    const bestRank = (t) => Math.min(gradeRank(t.grade_a?.grade), gradeRank(t.grade_b?.grade));
    list.sort((a, b) => bestRank(a) - bestRank(b) || byDate(a, b));
  } else list.sort(byDate);
  if (!list.length) return `<div class="card empty" style="margin-top:10px"><h3>No deals for ${esc(st.owner)} yet</h3></div>`;
  return list.map((t) => `<div class="trade-compact" id="receipt-${t.id}">
      ${feedHead(t, !!fresh && fresh.id === t.id)}
      ${st.open === t.id ? receiptCard(t) : ""}
    </div>`).join("");
}

window.setDealsOwner = (o) => { const st = dealsState(); st.owner = o; st.chip = null; st.open = autoOpenId(); logView(); };
window.setDealsSort = (s) => { const st = dealsState(); st.sort = s; st.chip = null; st.open = autoOpenId(); logView(); };
window.toggleReceipt = (id) => {
  const st = dealsState();
  const opening = st.open !== id;
  st.open = opening ? id : null;
  if (opening) st.scrollTo = id;
  logView();
};
window.openTradeReceipt = (id) => {
  const st = dealsState();
  st.owner = "";
  st.chip = null;
  st.mini[id] = "day";
  st.open = id;
  st.scrollTo = id;
  S.tradeView = "log";
  if (S.tab === "matchups" && subTab("matchups", "scoreboard") === "trades") tradesTab();
  else { setSub("matchups", "trades"); go("matchups"); }
};
window.setReceiptTab = (id, tab) => {
  dealsState().mini[id] = tab;
  logView();
  document.getElementById("receipt-" + id)?.scrollIntoView({ block: "nearest" });
};

/* Expanded receipt: a Trade Day | Since Then mini-switcher instead of a stack.
   Trade Day carries the frozen grade breakdown and the reasoning, shown
   directly; Since Then carries the hindsight grades and the actuals. */
function receiptCard(t) {
  const st = dealsState();
  const tab = st.mini[t.id] || "day";
  const cls = (t.verdict || {}).classification || {};
  const tooEarly = !t.since?.hindsight;
  const pAIds = JSON.stringify(t.players_a.map((p) => p.id));
  const pBIds = JSON.stringify(t.players_b.map((p) => p.id));
  const tagsHtml = (cls.tags || []).map((tag) => `<span class="pill">${esc(tag)}</span>`).join(" ");
  return `<div class="trade-receipt">
    <div class="seg mini-seg">
      <button class="${tab === "day" ? "on" : ""}" onclick="setReceiptTab('${t.id}','day')">Trade Day</button>
      <button class="${tab === "since" ? "on" : ""}" onclick="setReceiptTab('${t.id}','since')">Since Then${tooEarly ? " · too early" : ""}</button>
    </div>
    ${tab === "day" ? tradeDayPanel(t) : sincePanel(t)}
    <div class="receipt-foot">
      <div class="receipt-meta">${tagsHtml}</div>
      <button class="pill pill-btn" onclick='loadTradeInMachine(${t.team_a.id}, ${t.team_b.id}, ${pAIds}, ${pBIds})'>Load in Trade Machine →</button>
    </div>
  </div>`;
}

function tradeDayPanel(t) {
  const v = t.verdict || {};
  const ga = t.grade_a || {};
  const gb = t.grade_b || {};
  const fmtScore = (g) => (g.score !== undefined ? (g.score > 0 ? `+${g.score.toFixed(2)}` : g.score.toFixed(2)) : "0.00");
  const side = (team, g) => `
    <div class="receipt-mgr-card">
      <div class="receipt-mgr-head">
        <div class="receipt-mgr-info">
          <span class="receipt-mgr-name">${esc(team.name)}</span>
          <span class="receipt-mgr-owner">${esc(team.owner || "")}</span>
        </div>
        <span class="grade-badge ${gradeClass(g.grade)}">${g.grade || "C"}</span>
      </div>
      <div class="grade-lines">
        <div><span>Weekly Net</span><b>${fmtScore(g)} cats/wk</b></div>
        ${g.fit_benefit ? `<div><span>Fit benefit</span><b>${esc(g.fit_benefit)}</b></div>` : ""}
        ${g.cost_risk ? `<div><span>Cost risk</span><b>${esc(g.cost_risk)}</b></div>` : ""}
        <div><span>Confidence</span><b>${esc(g.confidence || "High")}</b></div>
      </div>
    </div>`;
  const whySide = (team, g) => (g.fit_benefit || g.cost_risk || g.confidence_reason) ? `
    <div class="why-line"><b>${esc(team.owner || team.name)}:</b>${g.fit_benefit ? ` Fit: ${esc(g.fit_benefit)}.` : ""}${g.cost_risk ? ` Risk: ${esc(g.cost_risk)}.` : ""}${g.confidence_reason ? ` Confidence ${esc((g.confidence || "High").toLowerCase())}: ${esc(g.confidence_reason)}.` : ""}</div>` : "";
  return `
    <div class="receipt-meta" style="margin-bottom:8px"><span class="pill">Graded on trade day${t.date ? ` · ${tradeDateLabel(t.date)}` : ""}</span></div>
    <div class="receipt-sides">
      ${side(t.team_a, ga)}
      ${side(t.team_b, gb)}
    </div>
    <div class="why-block">
      <div class="lab">Why it graded this way</div>
      ${v.reason ? `<div class="why-line">${esc(v.reason)}</div>` : ""}
      ${whySide(t.team_a, ga)}
      ${whySide(t.team_b, gb)}
    </div>`;
}

/* "Since Then": what the acquired players actually did for their new team,
   plus a hindsight grade rerun on those actuals. The frozen trade-day grade
   never changes; this block is computed fresh by the pipeline. */
function sinceLine(p) {
  if (!p.gp) return `<div class="since-line"><b>${esc(p.name)}</b> · No games yet</div>`;
  const pctFmt = (v) => (v ? v.toFixed(3).replace(/^0/, "") : ".000");
  return `<div class="since-line"><b>${esc(p.name)}</b> · ${p.gp} GP · ${p.pts.toFixed(1)}p ${p.reb.toFixed(1)}r ${p.ast.toFixed(1)}a ${p.stl.toFixed(1)}s ${p.blk.toFixed(1)}b ${p.tpm.toFixed(1)} 3pm · ${pctFmt(p.fg_pct)} FG · ${pctFmt(p.ft_pct)} FT · ${p.to.toFixed(1)} TO</div>`;
}

function sincePanel(t) {
  const s = t.since;
  if (!s) return `<div class="sub" style="margin-top:8px">No games logged since this deal yet.</div>`;
  const h = s.hindsight;
  const pair = (team, frozen, hg) => `
    <div class="since-pair-side">
      <span class="since-pair-name">${esc(team.owner || team.name)}</span>
      <span class="grade-badge sm ${gradeClass(frozen)}">${frozen || "C"}</span>
      <span class="since-arrow">→</span>
      ${hg ? `<span class="grade-badge sm ${gradeClass(hg.grade)}">${hg.grade}</span>` : `<span class="sub">not graded</span>`}
    </div>`;
  const sideCol = (team, players) => `
    <div class="receipt-mgr-card">
      <div class="receipt-mgr-head">
        <div class="receipt-mgr-info">
          <span class="receipt-mgr-name">${esc(team.name)}</span>
          <span class="receipt-mgr-owner">${esc(team.owner || "")}</span>
        </div>
      </div>
      ${(players || []).map(sinceLine).join("")}
    </div>`;
  return `<div class="since-box">
    <div class="since-head">
      <span class="sub">Through ${esc(s.through || "")}</span>
    </div>
    ${h ? `<div class="since-pairs">${pair(t.team_a, t.grade_a?.grade, h.grade_a)}${pair(t.team_b, t.grade_b?.grade, h.grade_b)}</div>`
      : `<div class="sub">Too early to grade: ${Math.min(s.games_a || 0, s.games_b || 0)} player games on the thin side since the deal. Actuals so far:</div>`}
    <div class="receipt-sides">
      ${sideCol(t.team_a, s.a)}
      ${sideCol(t.team_b, s.b)}
    </div>
  </div>`;
}

;
/* History: all-time owners, records, head to head */
function historyTab() {
  const H = S.history, owners = H.owners;
  $("#view").innerHTML = subnav("history", [["owners", "Owners"], ["h2h", "Head to Head"], ["records", "Records"], ["supers", "Superlatives"]]);
  const view = subTab("history", "owners");
  const bodyFn = { owners: histOwners, records: histRecords, supers: histSupers, h2h: histH2H }[view] || histOwners;
  const body = bodyFn(H, owners);
  panel().innerHTML = `<h1>All-Time</h1><div class="sub">${owners.length} owners across ${H.owners.flatMap((o) => o.seasons).map((s) => s.season).filter((v, i, a) => a.indexOf(v) === i).length} seasons</div>${body}`;
  markSortable($("#view"), ["Finish by Season"]);
}
const history = historyTab;

function histOwners(H, owners) {
  const seasons = [...new Set(owners.flatMap((o) => o.seasons.map((s) => s.season)))].sort();
  const cell = (x) => !x ? `<td class="fin"></td>` : x.champion ? `<td class="fin champ" title="${x.season}: champion">1</td>`
    : `<td class="fin ${(x.final_rank || x.seed) <= 3 ? "podium" : ""}" title="${x.season}: ${esc(x.team)}">${x.final_rank || x.seed}</td>`;
  return `<div class="card tbl-wrap"><table class="sortable">
    <tr><th class="l">Owner</th><th>Titles</th><th>Win %</th><th>Cat %</th><th class="l">Finish by Season</th></tr>
    ${owners.map((o) => { const g = o.w + o.l + o.t, c = o.cw + o.cl + o.ct;
      return `<tr><td class="l"><b>${esc(o.name)}</b><span class="sub">${o.seasons.length} season${o.seasons.length === 1 ? "" : "s"} · ${o.w}-${o.l}-${o.t}</span></td>
      <td>${o.titles || ""}</td><td>${((o.w + o.t / 2) / g * 100).toFixed(1)}</td><td>${((o.cw + o.ct / 2) / c * 100).toFixed(1)}</td>
      <td class="l"><table class="strip"><tr>${seasons.map((s) => cell(o.seasons.find((y) => y.season === s))).join("")}</tr></table></td></tr>`; }).join("")}
    <tr class="nosort"><td></td><td></td><td></td><td></td><td class="l"><table class="strip"><tr>${seasons.map((s) => `<td class="fin yr">${String(s).slice(2)}</td>`).join("")}</tr></table></td></tr>
  </table></div><div class="sub" style="margin-top:6px">Finish strip: final place each season. Filled = champion, tinted = top three.</div>`;
}

const recCard = (r) => `<div class="card rec${r.new ? " new" : ""}">${r.new ? '<span class="newtag">New this season</span>' : ""}<div class="rt">${esc(r.title)}</div><div class="rv">${esc(r.value)}</div>
  <div class="rw"><b>${esc(r.who)}</b>${r.team ? ` <span class="sub">${esc(r.team)}</span>` : ""}</div>
    <div class="sub">${esc(r.when)}${r.vs ? ` vs ${esc(r.vs)}` : ""}</div><div class="sub rb">${esc(r.blurb)}</div></div>`;
const recGroup = (list, g, title, note) => { const rs = list.filter((r) => r.group === g); return rs.length ? `<h2>${title}</h2>${note ? `<div class="sub">${note}</div>` : ""}<div class="grid recs">${rs.map(recCard).join("")}</div>` : ""; };

function histRecords(H) {
  const ties = Object.values(H.tied_cats).reduce((a, b) => a + b, 0);
  const group = (g, title, note) => recGroup(S.records?.records || [], g, title, note);
  return group("fame", "Hall of Fame", "Single-week records skip All-Star breaks and two-week finals.")
    + group("shame", "Hall of Shame", "Everything the league would rather forget.")
    + group("fun", "Strange but True", "")
    + `<h2>Closest Category Finishes</h2>
    <div class="sub">Exact ties are excluded. They have happened ${ties} times, most often in ${Object.entries(H.tied_cats).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} (${v})`).join(", ")}.</div>
    <div class="card tbl-wrap" style="margin-top:8px"><table class="sortable"><tr><th class="l">When</th><th class="l">Matchup</th><th>Cat</th><th>Final</th></tr>
      ${H.closest_cats.slice(0, 8).map((c) => `<tr><td class="l">${c.season} wk ${c.mp}</td><td class="l">${esc(c.home)} vs ${esc(c.away)}</td><td>${c.cat}</td><td>${fmt(c.hv, c.cid)} – ${fmt(c.av, c.cid)}</td></tr>`).join("")}</table></div>
    <h2>9-0 Sweeps</h2>
    <div class="card tbl-wrap"><table><tr><th class="l">When</th><th class="l">Winner</th><th class="l">Victim</th></tr>
      ${H.sweeps.slice(-8).reverse().map((s) => `<tr><td class="l">${s.season} wk ${s.mp}</td><td class="l">${esc(s.winner)}</td><td class="l">${esc(s.loser)}</td></tr>`).join("") || '<tr><td class="l" colspan="3">None yet</td></tr>'}</table></div>`;
}

function histSupers() {
  const list = S.supers?.records || [];
  if (!list.length) return `<div class="empty"><p>No superlatives yet. They need daily rosters, which the nightly refresh collects.</p></div>`;
  const years = [...new Set(list.map((r) => r.season))].sort();
  return `<div class="sub">All-time bests from ${years[0]} to ${years[years.length - 1]}. Each award goes to the single best season or game on record, with the year it happened. Totals count games spent in a starting slot.</div>`
    + recGroup(list, "yearbook", "Yearbook", "") + recGroup(list, "kings", "Category Kings", "")
    + recGroup(list, "games", "Single-Game Highs", "") + recGroup(list, "shame", "Hall of Shame", "");
}

function histH2H(H, owners) {
  const me = S.h2hOwner || owners[0].owner;
  const rows = owners.filter((o) => o.owner !== me).map((o) => { const r = H.h2h[me]?.[o.owner]; return r ? { o, w: r[0], l: r[1], t: r[2] } : null; }).filter(Boolean)
    .sort((a, b) => (b.w - b.l) - (a.w - a.l));
  const mx = Math.max(...rows.map((r) => r.w + r.l + r.t), 1);
  return `<div class="toolbar"><span class="sub">Record for</span><select onchange="S.h2hOwner=this.value;history()">${owners.map((o) => `<option value="${o.owner}" ${o.owner === me ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select></div>
    <div class="card">${rows.map((r) => { const n = r.w + r.l + r.t; return `<div class="h2h"><span class="nm">${esc(r.o.name)}</span>
      <span class="bar" style="width:${n / mx * 100}%"><i class="w" style="flex:${r.w}"></i><i class="t" style="flex:${r.t}"></i><i class="l" style="flex:${r.l}"></i></span>
      <span class="rec ${r.w > r.l ? "pos" : r.w < r.l ? "neg" : ""}">${r.w}-${r.l}${r.t ? `-${r.t}` : ""}</span></div>`; }).join("")}</div>
    <div class="sub" style="margin-top:6px">All seasons, playoffs included. Cobalt = wins, grey = losses.</div>`;
}
TABS.history = history;

;
/* Boot: one boot.json (started from <head>) carries the first screen; the rest of the
   data lazy-loads on idle. Loaded after every tab file. */
function applyBoot(boot) {
  S.meta = boot.meta; S.live = boot.live;
  S.seasons[boot.meta.current] = boot.season;
  S.cheerios = { seasons: { [boot.meta.current]: boot.cheerios } };
  S.swaps = boot.swaps; S.race = boot.race;
}

async function init() {
  const boot = (await window.__bootP) || (await j("data/boot.json"));
  if (boot) applyBoot(boot);
  else {  // boot.json missing (older deploy): fall back to the individual core files
    S.meta = await j("data/meta.json"); S.live = await j("data/live.json");
    S.season = S.meta.current; await loadSeason();
  }
  const meta = S.meta;
  $("#league-name").textContent = meta.league_name;
  document.title = meta.league_name + " · Analytics";
  S.season = meta.current;
  $("#season-select").innerHTML = [...meta.seasons].reverse().map((s) => `<option ${s === S.season ? "selected" : ""}>${s}</option>`).join("");
  $("#season-select").onchange = async (e) => { S.season = +e.target.value; S.week = null; await loadSeason(); await ensureTab(S.tab); render(); };
  document.querySelectorAll("#tabs button, #tabbar button").forEach((b) => (b.onclick = () => { if (b.closest("#tabbar")) haptic(); go(b.dataset.tab); }));
  markTradeNews();
  const tb = $("#theme");
  setTheme(document.documentElement.dataset.theme || "light");
  tb.onclick = () => { haptic(); setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"); };
  await loadSeason();
  // backwards compatible routing aliases
  const alias = {
    scoreboard: ["matchups", "scoreboard"], scores: ["matchups", "scoreboard"], sweat: ["matchups", "scoreboard"], recap: ["matchups", "recap"],
    standings: ["season", "standings"], power: ["season", "power"], race: ["season", "projections"], projections: ["season", "projections"],
    categories: ["teams", "categories"], cats: ["teams", "categories"], cheerios: ["teams", "cheerios"], absences: ["teams", "cheerios"], regret: ["matchups", "recap"],
    trades: ["matchups", "trades"], trade: ["matchups", "trades"],
    owners: ["history", "owners"], records: ["history", "records"], supers: ["history", "supers"], h2h: ["history", "h2h"],
  };
  let [h0, h1] = location.hash.slice(1).split("/");
  if (h1 && h1.includes("?")) {
    const qParts = h1.split("?");
    h1 = qParts[0];
    S.initQuery = new URLSearchParams(qParts[1]);
  }
  if (alias[h0]) {
    const [tgtTab, tgtSub] = alias[h0];
    h0 = tgtTab;
    if (!h1) h1 = tgtSub;
  }
  if (h0 === "matchups" && ["auto", "compact", "full"].includes(h1)) {
    store.set("detail", h1);
    h1 = "scoreboard";
  }
  if (h0 && h1) S.sub[h0] = h1;
  S.tab = TABS[h0] ? h0 : "matchups";
  go(S.tab);
  prewarm();
}

/* after first paint, quietly fetch everything boot.json left out, then re-render once
   so blocks that depend on the full files (other weeks, awards) fill in */
function prewarm() {
  const load = () => Promise.all([
    loadLazy("history"), loadLazy("records"), loadLazy("supers"), loadLazy("lineup"),
    loadLazy("collapse"), loadLazy("rosters"), loadLazy("trades"),
    loadFullSwaps(), loadFullRace(), loadCheerios(S.meta.current),
  ]).then(() => render());
  if ("requestIdleCallback" in window) requestIdleCallback(load, { timeout: 2500 });
  else setTimeout(load, 300);
}

/* pull down at the top of the page to reload the data, like a native list */
/* the small status pill: pull hints sit at the top (the page opens up as you pull); results sit above the tab bar, clear of the header */
let toastTimer;
const toast = (txt, show, top = false) => {
  const p = $("#ptr");
  clearTimeout(toastTimer);
  p.textContent = txt;
  p.classList.toggle("top", top);
  if (show) {
    p.style.display = "block";
    void p.offsetWidth;  // let the browser paint the start state so the slide-in animates
    p.classList.add("show");
  } else {
    p.classList.remove("show");
    // fully remove it afterwards: iOS tints the status bar from fixed elements at the top edge, even invisible ones
    toastTimer = setTimeout(() => { p.style.display = "none"; }, 260);
  }
};

/* if the page itself was redeployed, reload it so the new scripts and styles load too */
async function pageIsStale() {
  try {
    const html = await (await fetch("index.html?t=" + Date.now(), { cache: "no-store" })).text();
    const hashes = (t) => [...t.matchAll(/(?:src|href)="((?:js\/|img\/|style)[^"]+)"/g)].map((x) => x[1]).sort().join();
    return hashes(html) !== hashes(document.documentElement.outerHTML);
  } catch { return false; }
}

/* dot the Matchups tab (header and tab bar alike) while a fresh trade is news;
   the Trades sub-tab gets the same flag inside subnav() */
function markTradeNews() {
  document.querySelectorAll('#tabs button[data-tab="matchups"], #tabbar button[data-tab="matchups"]')
    .forEach((b) => b.classList.toggle("has-news", tradeNews()));
}

/* Hash-gated refresh: meta.json carries a content hash per data file, so a refresh
   costs one small fetch and refetches only the files that actually changed. */
async function refreshData() {
  if (await pageIsStale()) { location.reload(); return; }
  const t = Date.now();
  const meta = await j("data/meta.json?t=" + t);
  if (!meta) return;
  const old = (S.meta && S.meta.hashes) || {};
  const changed = Object.keys(meta.hashes || {}).filter((f) => meta.hashes[f] !== old[f]);
  S.meta = meta;
  if (!changed.length) { markTradeNews(); render(); return; }
  // boot.json is derived from these files; if any moved, pull the fresh boot first
  const bootFiles = ["live.json", `season_${meta.current}.json`, `cheerios_${meta.current}.json`, "swaps.json", "race.json"];
  if (changed.some((f) => bootFiles.includes(f))) {
    const boot = await j("data/boot.json?t=" + t);
    if (boot) applyBoot(boot);
  }
  const jobs = [];
  for (const [key, file] of Object.entries(LAZY)) if (changed.includes(file) && lazyDone[key]) jobs.push(loadLazy(key, true));
  if (changed.includes("swaps.json") && swapsFull) jobs.push(loadFullSwaps(true));
  if (changed.includes("race.json") && raceFull) jobs.push(loadFullRace(true));
  if (changed.includes(`cheerios_${meta.current}.json`) && cheeriosDone[meta.current]) jobs.push(loadCheerios(meta.current, true));
  for (const y of Object.keys(S.seasons)) if (changed.includes(`season_${y}.json`)) delete S.seasons[y];
  for (const y of Object.keys(cheeriosDone)) if (changed.includes(`cheerios_${y}.json`) && +y !== meta.current) jobs.push(loadCheerios(y, true));
  await Promise.all(jobs);
  await loadSeason(changed.includes(`season_${S.season}.json`));
  await ensureTab(S.tab);
  markTradeNews();
  render();
}
(function pullToRefresh() {
  let y0 = null, dy = 0, armed = false;
  const say = toast;
  addEventListener("touchstart", (e) => { y0 = window.scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null; dy = 0; armed = false; }, { passive: true });
  addEventListener("touchmove", (e) => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (dy > 12) say(dy > 90 ? "Release to refresh" : "Pull to refresh", true, true);
    if (dy > 90 && !armed) { armed = true; haptic(); }
  }, { passive: true });
  addEventListener("touchend", async () => {
    if (y0 != null && dy > 90) { say("Updating", true); await refreshData(); say("Up to date", true); setTimeout(() => say("", false), 900); }
    else say("", false);
    y0 = null;
  });
})();

/* refresh button in the header: the same reload as pulling down, for when the gesture is not handy */
$("#refresh").onclick = async () => {
  const b = $("#refresh");
  if (b.classList.contains("spin")) return;
  haptic(); b.classList.add("spin"); toast("Updating", true);
  await refreshData();
  b.classList.remove("spin"); toast("Up to date", true); setTimeout(() => toast("", false), 1200);
};

init();

/* the service worker keeps the shell and boot data on the device, so home-screen
   launches paint without waiting on the network (see sw.js) */
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
