"""Build site/data/*.json from the raw ESPN files.

    python pipeline/build.py                      # rebuild every feature from data/raw
    python pipeline/build.py --fetch              # pull ESPN first
    python pipeline/build.py --only live,records  # rebuild just some features

Each feature lives in pipeline/features/ and writes its own JSON file(s), so one feature
failing never takes the others down.
"""
import json
import sys
import traceback

import injuries
from espn_client import ROOT
from features import cheerios, collapse, history, lineup, live, race, records, standings, superlatives, swaps, trades
from matchups import CURRENT

RAW = ROOT / "data" / "raw"
OUT = ROOT / "site" / "data"
OWNERS = ROOT / "config" / "owners.json"


def read(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def write(name, obj):
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text(json.dumps(obj, separators=(",", ":")), encoding="utf-8")


def seasons_available():
    return sorted(int(p.name) for p in RAW.iterdir() if p.name.isdigit() and (p / "league.json").exists())


def load_owner_config(per_season):
    """config/owners.json maps owner id -> display name; new owners are added automatically."""
    cfg = read(OWNERS) or {}
    for data, _, _ in per_season.values():
        for t in data["standings"]:
            cfg.setdefault(t["owner"], {"name": t["owner_name"]})
    OWNERS.parent.mkdir(exist_ok=True)
    OWNERS.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return cfg


def league_name():
    d = read(RAW / str(CURRENT) / "league.json")
    return (d or {}).get("settings", {}).get("name", "League")


def run(name, only, fn):
    """Run one feature, writing whatever files it returns. Failures are reported, not fatal."""
    if only and name not in only:
        return []
    try:
        files = fn() or {}
    except Exception:
        print(f"[{name}] FAILED:")
        traceback.print_exc()
        return []
    for fname, obj in files.items():
        write(fname, obj)
    return list(files)


# The ten client scripts in the order index.html loads them; the build concatenates
# them into one hashed bundle so boot costs a single request instead of ten.
JS_ORDER = ["core.js", "odds.js", "tab-scoreboard.js", "tab-standings.js", "tab-race.js",
            "tab-categories.js", "tab-cheerios.js", "tab-trades.js", "tab-history.js", "main.js"]


def _minify_js(text):
    """Minify the generated bundle. The sources stay readable; only the shipped
    artifact shrinks. Falls back to the raw text if the minifier is unavailable,
    so a missing dependency can never break the build."""
    try:
        import rjsmin
        return rjsmin.jsmin(text)
    except Exception:
        return text


def _minify_css(text):
    """Minify the stylesheet into its generated style.<hash>.css form (same
    fallback rule as _minify_js: raw text rather than a broken build)."""
    try:
        import csscompressor
        return csscompressor.compress(text)
    except Exception:
        return text


def stamp_assets(root=None):
    """Bundle the client scripts into one minified, hashed app.<hash>.js, ship the
    stylesheet as a minified, hashed style.<hash>.css, and add ?v=<content hash>
    to the icon links so browsers never serve stale files."""
    import hashlib
    import re
    from pathlib import Path
    root = ROOT if root is None else Path(root)
    page = root / "site" / "index.html"
    html = page.read_text(encoding="utf-8")
    original = html

    js_dir = root / "site" / "js"
    bundle = _minify_js("\n;\n".join((js_dir / name).read_text(encoding="utf-8") for name in JS_ORDER))
    digest = hashlib.md5(bundle.encode("utf-8")).hexdigest()[:8]
    for stale in js_dir.glob("app.*.js"):
        stale.unlink()
    (js_dir / f"app.{digest}.js").write_text(bundle, encoding="utf-8")
    html = re.sub(r'(?:<script src="js/[\w.-]+\.js(?:\?v=\w+)?"></script>\s*)+',
                  f'<script src="js/app.{digest}.js"></script>\n', html)

    # The stylesheet ships as a generated minified file under a content hash,
    # the same pattern as the JS bundle: style.css itself stays the readable
    # source, and the hash in the filename is what the service worker keys on.
    site_dir = root / "site"
    css = _minify_css((site_dir / "style.css").read_text(encoding="utf-8"))
    css_digest = hashlib.md5(css.encode("utf-8")).hexdigest()[:8]
    for stale in site_dir.glob("style.[0-9a-f]*.css"):
        if stale.name != f"style.{css_digest}.css":
            stale.unlink()
    (site_dir / f"style.{css_digest}.css").write_text(css, encoding="utf-8")
    html = re.sub(r'href="(?:style\.css|style\.[0-9a-f]{8}\.css)(?:\?v=\w+)?"',
                  f'href="style.{css_digest}.css"', html)

    def tag(m):
        path = root / "site" / m.group(2)
        digest = hashlib.md5(path.read_bytes()).hexdigest()[:8] if path.exists() else "0"
        return f'{m.group(1)}{m.group(2)}?v={digest}"'

    new = re.sub(r'((?:src|href)=")((?:img/[\w-]+\.(?:png|svg)))(?:\?v=\w+)?"', tag, html)
    # Write whenever the finished page differs from disk, not only when the
    # style/image stamps moved: a JS-only change swaps the bundle above, and
    # gating on the tag substitution alone left index.html pointing at the
    # deleted old bundle.
    if new != original:
        page.write_text(new, encoding="utf-8")


def data_hashes():
    """Content hash per data file, so the client's refresh can refetch only what changed."""
    import hashlib
    return {p.name: hashlib.md5(p.read_bytes()).hexdigest()[:8]
            for p in sorted(OUT.glob("*.json")) if p.name not in ("meta.json", "boot.json")}


def last_trade_ms():
    """Newest completed trade's execution time (ms), or None. Stamped into meta so
    the client can dot the Trades tab for a day after a deal without loading trades.json."""
    doc = read(OUT / "trades.json") or {}
    dates = [t.get("date") for t in doc.get("completed") or [] if t.get("date")]
    return max(dates) if dates else None


def build_boot(meta):
    """The first screen in one file: meta, live, the current season, and the current
    week's slices of cheerios, swaps and race. Every other data file lazy-loads."""
    cur = str(meta["current"])
    live = read(OUT / "live.json") or {"active": False}
    season = read(OUT / f"season_{cur}.json") or {}
    week = str(live.get("mp") or season.get("current_mp") or "")
    ch = read(OUT / f"cheerios_{cur}.json") or {}
    sw = read(OUT / "swaps.json") or {}
    rc = read(OUT / "race.json") or {}
    return {
        "meta": meta,
        "live": live,
        "season": season,
        "cheerios": {"live": ch.get("live") or [], "weeks": {week: (ch.get("weeks") or {}).get(week, [])} if week else {}},
        "swaps": {"matchups": sw.get("matchups") or [], "weeks": {week: (sw.get("weeks") or {}).get(week, [])} if week else {}},
        "race": {"k": rc.get("k"), "seasons": {cur: (rc.get("seasons") or {}).get(cur)}},
    }


def main():
    if "--fetch" in sys.argv:
        import fetch
        fetch.main()
    only = set()
    for a in sys.argv[1:]:
        if a.startswith("--only="):
            only = set(a.split("=", 1)[1].split(","))
        elif a == "--only" and sys.argv.index(a) + 1 < len(sys.argv):
            only = set(sys.argv[sys.argv.index(a) + 1].split(","))

    # core: per-season standings feed every other feature
    owners_cfg = read(OWNERS) or {}
    per_season = {s: standings.build_season(s, read(RAW / str(s) / "league.json"), owners_cfg) for s in seasons_available()}
    owners_cfg = load_owner_config(per_season)
    per_season = {s: standings.build_season(s, read(RAW / str(s) / "league.json"), owners_cfg) for s in per_season}
    written = []
    for s, (data, _, _) in per_season.items():
        write(f"season_{s}.json", data)
        written.append(f"season_{s}.json")

    league = read(RAW / str(CURRENT) / "league.json")
    written += run("history", only, lambda: {"history.json": history.build_history(per_season, owners_cfg)})
    written += run("records", only, lambda: {"records.json": {"records": records.build_records(per_season)}})
    live_out = {}
    def do_live():
        out = live.build(league, per_season[CURRENT][0], read(RAW / str(CURRENT) / "roster.json"),
                         read(RAW / str(CURRENT) / "proschedule.json"), injuries_doc=injuries.load(RAW / str(CURRENT)))
        live_out.update(out or {})
        if out and out.get("active"):
            live.update_win_chance_log(RAW / str(CURRENT) / "win_chance_log.json", out)
        return {"live.json": out or {"active": False}}
    written += run("live", only, do_live)
    def do_cheerios():
        full = cheerios.build(per_season, RAW)
        return {f"cheerios_{s}.json": obj for s, obj in (full or {}).get("seasons", {}).items()}
    written += run("cheerios", only, do_cheerios)
    written += run("collapse", only, lambda: {"collapse.json": collapse.build(per_season, RAW)})
    written += run("lineup", only, lambda: {"lineup.json": lineup.build(per_season, RAW)})
    written += run("swaps", only, lambda: {"swaps.json": swaps.build(per_season, RAW, live_out)})
    written += run("race", only, lambda: {"race.json": race.build(per_season, RAW, live_out)})
    written += run("superlatives", only, lambda: {"superlatives.json": superlatives.build(per_season, RAW)})
    written += run("trades", only, lambda: trades.build(CURRENT, RAW))
    stamp_assets()
    meta = {"current": CURRENT, "seasons": sorted(per_season), "league_name": league_name()}
    meta["last_trade_ms"] = last_trade_ms()
    meta["hashes"] = data_hashes()
    write("meta.json", meta)
    write("boot.json", build_boot(meta))
    print(f"wrote {len(written) + 2} files to {OUT}")
    if live_out.get("active"):
        print(live.summary(live_out))


if __name__ == "__main__":
    main()
