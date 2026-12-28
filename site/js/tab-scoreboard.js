/* Scoreboard: the current matchup week. Compact shows scores, the win-chance bar and the
   rolling trail; Full (the Sweat Board) adds per-category odds, the closest categories and
   who plays tonight. Auto picks Full on the final day of the week. */
const todayET = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const isFinalDay = (L) => !!(L?.active && (L.final_day || L.end_date === todayET()));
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
const isPhone = () => window.matchMedia("(max-width: 599px)").matches;
function tiles(list) {
  const first = (n) => esc(String(n).split(" ")[0]);
  return `<div class="tiles" id="tiles" style="--n:${list.length}">${list.map((x, i) => {
    const lead = leadOf(x.hw, x.aw, x.t);
    const row = (side, name, num) => `<span class="${lead === side ? "trow lead" : "trow"}"><span class="tn">${first(name)}</span><b class="tv">${num}</b></span>`;
    return `<button class="${i === 0 ? "tile on" : "tile"}" aria-pressed="${i === 0}" onclick="goCard(${i})" aria-label="${esc(x.h)} versus ${esc(x.a)}">
    ${row("h", x.h, x.hw)}
    ${row("a", x.a, x.aw)}${x.t ? `<span class="ttie">${x.t} tied</span>` : ""}</button>`; }).join("")}</div>`;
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
    tl.forEach((t, k) => { t.classList.toggle("on", k === i); t.setAttribute("aria-pressed", k === i ? "true" : "false"); });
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
matchMedia("(max-width: 599px)").addEventListener("change", () => { if (S.tab === "scoreboard") scoreboard(); });  // rebuild the deck (or drop its copies) when the width crosses the phone breakpoint

function scoreCard(m, d, lm) {
  const rev = Object.fromEntries(d.cats.map((c) => [c.id, c.reverse]));
  const lead = (c) => { const h = m.hs[c], a = m.as[c]; if (h == null || a == null || h === a) return 0; return (rev[c] ? h < a : h > a) ? 1 : -1; };
  const h = d.teams[m.home], a = d.teams[m.away];
  const tag = m.tier !== "NONE" ? (m.tier.startsWith("WINNERS") ? "Playoffs" : "Consolation") : lm ? "Live" : "Final";
  const lockNote = lm?.hidden ? `<div class="sub mt-2">Odds unlock when every starter has tipped off (${lm.lock.home[0] + lm.lock.away[0]} of ${lm.lock.home[1] + lm.lock.away[1]} locked).</div>` : "";
  const odds = lm && !lm.hidden ? `<div class="wp"><div class="h" style="width:${lm.p_home_win * 100}%">${lm.p_home_win >= .12 ? pct(lm.p_home_win) : ""}</div>${lm.p_tie >= .03 ? `<div class="t" style="width:${lm.p_tie * 100}%"></div>` : ""}<div class="a" style="width:${lm.p_away_win * 100}%">${lm.p_away_win >= .12 ? pct(lm.p_away_win) : ""}</div></div><div class="sub mt-1">Win chance${lm.p_tie > 0.03 ? ` (tie ${pct(lm.p_tie)})` : ""}</div>` : "";
  return `<div class="card mu">
    <div class="mu-head"><div class="teams"${lm ? ` data-lead="${leadOf(m.hw, m.aw, m.t)}"` : ""}>
      <div class="tm h ${m.hw > m.aw ? "" : "dim"}">${esc(h.name)}<small>${esc(h.owner_name)}</small></div>
      <div class="score">${m.hw}–${m.aw}${m.t ? `–${m.t}` : ""}<small>${tag}</small></div>
      <div class="tm a ${m.aw > m.hw ? "" : "dim"}">${esc(a.name)}<small>${esc(a.owner_name)}</small></div></div>${odds}${lockNote}</div>
    ${lm ? rollChart(lm) : ""}
    <div class="cats">${d.cats.map((c) => { const l = lead(c.id);
      return `<div class="cat sb noclick"><div class="v h ${l > 0 ? "win" : l < 0 ? "lose" : ""}">${fmt(m.hs[c.id], c.id)}</div>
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
  const seg = isLive ? `<div class="seg">${[["auto", "Auto"], ["compact", "Compact"], ["full", "Full"]].map(([k, l]) => `<button class="${pref === k ? "on" : ""}" aria-pressed="${pref === k}" onclick="setDetail('${k}')">${l}</button>`).join("")}</div>` : "";
  const picker = `<label class="wksel">Week <select onchange="S.week=+this.value;scoreboard()" aria-label="Choose a week">${[...d.weeks].reverse().map((w) => `<option value="${w.mp}"${w.mp === S.week ? " selected" : ""}>${weekName(w, d, L)}</option>`).join("")}</select></label>`;
  const toggle = `<div class="toolbar">${seg}${picker}</div>`;
  let body;
  if (full) {
    const list = L.matchups.map((m) => ({ h: m.home_owner, a: m.away_owner, hw: m.now.hw, aw: m.now.aw, t: m.now.t }));
    const byHome = Object.fromEntries(w.matchups.map((x) => [x.home, x]));
    body = `${oddsHeader(L)}${tiles(list)}<div class="grid deck" id="deck">${L.matchups.map((m, i) => (m.hidden ? scoreCard(byHome[m.home], d, m) : oddsCard({ ...m, i }))).join("")}</div>`;
  } else {
    const live = (m) => (isLive ? L.matchups.find((x) => x.home === m.home) : null);
    const list = w.matchups.map((m) => ({ h: d.teams[m.home].owner_name, a: d.teams[m.away].owner_name, hw: m.hw, aw: m.aw, t: m.t }));
    body = `${tiles(list)}<div class="grid deck mt-3" id="deck">${w.matchups.map((m) => scoreCard(m, d, live(m))).join("")}</div>`;
  }
  const liveSub = isLive && !full && L.asof_ms ? `<div class="sub">Updated ${new Date(L.asof_ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>` : "";
  panel().innerHTML = `${toggle}<h1>Week ${S.week} ${full ? "Sweat Board" : "Scoreboard"}</h1>
    ${isLive ? liveSub : S.week === d.current_mp ? (weekDone(w) ? `<div class="sub">Final.</div>` : "") : `<div class="sub">Final.</div>`}${body}`;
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
  const picker = `<label class="wksel">Week <select onchange="S.week=+this.value;weeklyRecap()" aria-label="Choose a week">${[...d.weeks].reverse().map((wk) => `<option value="${wk.mp}"${wk.mp === S.week ? " selected" : ""}>${weekName(wk, d, L)}</option>`).join("")}</select></label>`;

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
    cards.push(`<div class="award-link" onclick="openTradeReceipt('${tr.id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openTradeReceipt('${tr.id}')}" role="button" tabindex="0" title="View the full breakdown">${makeAwardCard({
      badge: cls.name ? `🤝 ${cls.name}` : "🤝 Blockbuster Trade",
      badgeClass: v.outcome === "clear_win" ? "drama" : v.outcome === "win_win" ? "good" : "drama",
      metric: `${ga.grade || "C"} vs ${gb.grade || "C"}`,
      title: `${tr.team_a.name} ⇄ ${tr.team_b.name}`,
      subtitle: `${tr.team_a.owner || tr.team_a.name} & ${tr.team_b.owner || tr.team_b.name}`,
      narrative: `${cls.roast ? `${esc(cls.roast)} ` : ""}Verdict: <b>${esc(v.outcome_label || "Fair Trade")}</b> (${esc(v.margin_str || tr.margin)}).`
    })}<div class="award-more">Full breakdown →</div></div>`);
  }

  const debriefs = w.matchups.map((m) => {
    const h = d.teams[m.home], a = d.teams[m.away];
    const sw = swapsBlock(m, h, a, S.week);
    const ch = cheeriosBlock(m, h, a, S.week);
    return `<div class="card mt-3">
      <div class="debrief-head">
        <div><b>${esc(h.name)}</b> <span class="sub inl">(${esc(h.owner_name)})</span> vs <b>${esc(a.name)}</b> <span class="sub inl">(${esc(a.owner_name)})</span></div>
        <div class="debrief-score">${m.hw}–${m.aw}${m.t ? `–${m.t}` : ""}</div>
      </div>
      ${sw || '<div class="sub mt-2">No bench regrets this week.</div>'}
      ${ch}
    </div>`;
  }).join("");

  panel().innerHTML = `<div class="toolbar">${picker}</div>
    <h1>Week ${S.week} Recap</h1>
    ${isLive ? `<div class="sub">In-progress week. Awards finalize when all games finish.</div>` : ""}
    <div class="awards-grid">
      ${cards.join("")}
    </div>
    <h2 class="mt-6">Matchup Debriefs</h2>
    ${debriefs}`;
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
  const line = (list, t) => (list || []).map((x) => {
    const flipped = x.to[0] > x.to[1] && x.from[0] <= x.from[1];
    return `<div class="rl"><b>${esc(t.name)}</b>: start <b>${esc(x.in)}</b> over ${esc(x.out)} this week and it's ${fmtRec(x.to)} instead of ${fmtRec(x.from)}.${flipped ? ' <span class="flip">Would have flipped the matchup</span>' : ""}</div>`;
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
  const line = (side, t) => {
    if (!side || !side.games) return "";
    const names = side.missed.map((p) => `${esc(p.name)}${p.games > 1 ? ` (${p.games})` : ""}`).join(", ");
    const gain = side.cats_lost ? `, +${side.cats_lost} categor${side.cats_lost === 1 ? "y" : "ies"}` : "";
    return `<div class="rl"><b>${esc(t.name)}</b> missed ${side.games} starter game${side.games === 1 ? "" : "s"}: ${names}.
      Healthy: <b>${fmtRec(side.healthy)}</b>${gain}${side.flips ? ' <span class="flip">Would have flipped the matchup</span>' : ""}</div>`;
  };
  const body = line(entry.home_side, h) + line(entry.away_side, a);
  return `<div class="cheerios"><h4>Red Cheerios, Absences</h4>${body || '<div class="sub">Every starter who was supposed to play has played.</div>'}</div>`;
}
