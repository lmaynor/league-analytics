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
  const sweatLink = h0 === "sweat";  // #sweat originally opened the Sweat Board itself (detail=full); the Oct 26 nav restructure kept the landing but dropped the mode
  if (alias[h0]) {
    const [tgtTab, tgtSub] = alias[h0];
    h0 = tgtTab;
    if (!h1) h1 = tgtSub;
  }
  if (sweatLink) store.set("detail", "full");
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
