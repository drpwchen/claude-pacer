#!/usr/bin/env python3
"""usage_verdict.py — THE canonical way to interpret Claude Code usage limits.

Reads <state-dir>/limits.json (written by statusline.cjs) and prints a one-line
verdict: GO / PACE / STOP, with reasoning. Never interpret limits.json raw
numbers yourself — this script encodes the arithmetic that agents keep getting
wrong:

  1. Reset arithmetic: if now > resets_at the window HAS reset — usage is ~0%
     even though the file still shows the old high number (the file only updates
     when a statusline renders, i.e. after someone types).
  2. 7d false alarms: a high 7d% is IGNORED when the 7d window resets before the
     current 5h window ends — it cannot constrain anything you do now.
  3. Pace-aware projection: pace = used% / elapsed% of the 5h window (<1 =
     behind pace, headroom). Projection = max(whole-window average rate,
     least-squares slope of the last 30 min extrapolated only over the span it
     was sampled, average rate beyond). A projected overrun alone triggers PACE
     only when pace >= 0.9 — a dispatch burst while behind pace is reported, not
     acted on. Right after a burst the projection OVERestimates; the hard STOP
     threshold still rules either way. In the first 20 min of a window the
     projection never triggers PACE on its own (1% after 1 min would project
     300%) — only pct >= soft does.
  4. Clock: reset times print HH:MM when they fall on the same day as now,
     MM-DD HH:MM otherwise, so a reset tomorrow is never read as today.
  5. Plans without a 5h cap (limits.json "five_hour": null or no five_hour key,
     usable seven_day block): judged by the 7d window instead of NO-DATA, the
     ideal line drawn linearly
     from the week's start to the 7d reset (redrawn after a free reset, i.e. an
     sd_pct drop of >= 10 in limits-history.jsonl between samples <= 36 h apart
     that lands <= 30%; a fall after a longer silence, or one that lands higher,
     cannot be told from a rescaled percentage and is not trusted);
     already reset / ON / RICH =
     GO, TIGHT (>= 10 ahead of the line, or on course to hit 100% >= 12 h before
     the reset) = PACE, >= 95% = STOP. The line starts "<VERDICT> — 此方案無 5h
     上限，依 7d：". A five_hour block that is present but malformed ({} or no
     numbers) is still NO-DATA. With five_hour present nothing changes.

Single copy: budget-guard.cjs tells agents to run the usage_verdict.py next to
it. To keep one shared copy elsewhere (e.g. ~/.claude/scripts/), put
extras/usage_verdict_shim.py next to budget-guard.cjs under that name — it runs
THIS file, so there is only ever one copy to edit.

State dir: --dir <path> > $CLAUDE_PACER_DIR > ~/.claude/claude-pacer

Usage:  python usage_verdict.py [--json] [--dir <path>]
        python usage_verdict.py --ratio   # estimate 7d/5h cap ratio
Exit codes: 0=GO, 1=PACE, 2=STOP, 3=no data.
Test clock: $USAGE_VERDICT_NOW (epoch seconds) overrides now.

--ratio: empirically estimates cap_7d/cap_5h from limits-history.jsonl. Both
windows count the same (model-weighted) consumption C, so over an interval
with no resets: d5h = C/cap_5h, d7d = C/cap_7d -> ratio = sum(d5h)/sum(d7d),
summed across all clean intervals to beat integer-percentage quantization.
The ratio is plan-dependent and can change when Anthropic adjusts limits —
re-estimate periodically, never treat as a permanent constant.
"""
import json, math, os, sys, time, datetime

if "--dir" in sys.argv:
    DIR = sys.argv[sys.argv.index("--dir") + 1]
else:
    DIR = os.environ.get("CLAUDE_PACER_DIR") or os.path.expanduser("~/.claude/claude-pacer")
LIMITS = os.path.join(DIR, "limits.json")
HISTORY = os.path.join(DIR, "limits-history.jsonl")
CONFIG = os.path.join(DIR, "config.json")

SOFT, HARD, NEAR_RESET = 85, 93, 20
EARLY_MIN = 20  # window minutes before the projection may trigger PACE by itself
try:
    cfg = json.load(open(CONFIG))
    cfg = cfg.get("guard", cfg)
    SOFT = cfg.get("soft_pct", SOFT); HARD = cfg.get("hard_pct", HARD)
    NEAR_RESET = cfg.get("near_reset_min", NEAR_RESET)
except Exception:
    pass


NOW = float(os.environ.get("USAGE_VERDICT_NOW") or time.time())


def clock(ts):
    """HH:MM if on the same day as NOW, else MM-DD HH:MM so a reset tomorrow isn't read as today."""
    t = datetime.datetime.fromtimestamp(ts)
    if t.date() == datetime.datetime.fromtimestamp(NOW).date():
        return t.strftime("%H:%M")
    return t.strftime("%m-%d %H:%M")


def estimate_ratio():
    """cap_7d/cap_5h from paired deltas in history; needs heavy-usage days to converge."""
    groups = {}  # (resets_at, sd_resets) -> [samples]
    try:
        with open(HISTORY) as f:
            for line in f:
                try:
                    s = json.loads(line)
                except Exception:
                    continue
                if s.get("pct") is None or s.get("sd_pct") is None:
                    continue
                groups.setdefault((s.get("resets_at"), s.get("sd_resets")), []).append(s)
    except FileNotFoundError:
        print("NO-DATA: no limits-history.jsonl yet.")
        return 3
    d5, d7, spans = 0.0, 0.0, 0
    for key, ss in groups.items():
        if None in key or len(ss) < 2:
            continue
        ss.sort(key=lambda s: s["ts"])
        a, b = ss[0], ss[-1]
        if b["pct"] >= a["pct"] and b["sd_pct"] >= a["sd_pct"]:
            d5 += b["pct"] - a["pct"]
            d7 += b["sd_pct"] - a["sd_pct"]
            spans += 1
    if d7 < 5:
        print("INSUFFICIENT DATA: accumulated 7d delta only %.0f%% across %d window-pairs "
              "(need >=5%% to beat integer rounding; total 5h delta so far %.0f%%). "
              "Keep collecting — heavy-usage days converge fastest." % (d7, spans, d5))
        return 3
    ratio = d5 / d7
    duty = ratio / 33.6  # 33.6 five-hour windows per week
    conf = "rough" if d7 < 15 else "decent" if d7 < 40 else "good"
    print("cap_7d/cap_5h ~= %.1f  (from sum d5h=%.0f%% / d7d=%.0f%% over %d window-pairs; confidence: %s)\n"
          "-> at sustained full burn, the weekly cap supports ~%.1f full 5h windows (~%.0f%% duty cycle).\n"
          "Plan-dependent snapshot — re-estimate after any Anthropic limit change."
          % (ratio, d5, d7, spans, conf, ratio, duty * 100))
    return 0


# ---- plans without a 5h cap: judge by 7d ----
# If another tool re-implements this 7d judgement (e.g. a dispatcher that falls back to its own
# copy when this script is unavailable), keep its constants and rules in step with these.
SD_RICH, SD_TIGHT = -15, 10   # 7d used minus ideal line: <= -15 RICH (behind), >= +10 TIGHT (ahead)
SD_TIGHT_HOURS = 12           # on course to hit 100% this many hours (or more) before the reset = TIGHT
SD_DROP = 10                  # sd_pct falling this much inside one window = free reset; redraw the line from there ...
SD_RESET_MAX_GAP_H = 36       # ... but only if the two samples are this close (statusline samples are hours apart, not days: a longer silence is unverifiable)
SD_RESET_LAND = 30            # ... and the fall lands this low: the real resets restarted from ~0 (e.g. 99 -> 0); a 98 -> 77 fall is not trusted
SD_PROJ_MIN_H = 6             # no projection until this many hours after the line's start
SD_RECENT_H = 24              # projected rate = max(whole-span average, last this-many hours)
SD_BINDING = 95               # 7d >= this % and not reset yet = STOP
NO5H_NOTE = "此方案無 5h 上限，依 7d"


def _finite(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def no_five_hour_plan(d, now):
    """five_hour key absent or null, seven_day usage a finite number >= 0, reset in (now - 7d, now + 8d].
    A five_hour block that exists but is malformed is NOT this — that stays NO-DATA."""
    if not isinstance(d, dict) or d.get("five_hour") is not None:
        return False
    sd = d.get("seven_day")
    if not (isinstance(sd, dict) and _finite(sd.get("used_percentage")) and sd["used_percentage"] >= 0
            and _finite(sd.get("resets_at"))):
        return False
    return now - 7 * 86400 < sd["resets_at"] <= now + 8 * 86400


def seven_day_history():
    """limits-history samples with numeric ts + sd_pct (5h pct may be absent), oldest first."""
    out = []
    try:
        with open(HISTORY, encoding="utf-8") as f:
            for line in f:
                try:
                    s = json.loads(line)
                except ValueError:
                    continue
                if isinstance(s, dict) and isinstance(s.get("ts"), (int, float)) \
                        and isinstance(s.get("sd_pct"), (int, float)):
                    out.append(s)
    except (OSError, ValueError):
        pass
    return sorted(out, key=lambda s: s["ts"])


def seven_day_tier(sd, now):
    """{pct, line, tier, why, start, resets}: ideal line from resets - 7d (or the last free reset) to resets."""
    pct, resets = sd["used_percentage"], sd["resets_at"]
    if now >= resets:
        return {"pct": float(pct), "line": 0.0, "tier": "ON", "start": resets, "resets": resets,
                "why": "7d 視窗 %s 已重置（檔裡的 %d%% 是舊值，下一次 statusline 才更新）" % (clock(resets), pct)}
    start = resets - 7 * 86400
    pts = [s for s in seven_day_history() if start <= s["ts"] / 1000 <= now]
    for i in range(1, len(pts)):
        if pts[i]["sd_pct"] <= pts[i - 1]["sd_pct"] - SD_DROP \
                and (pts[i]["ts"] - pts[i - 1]["ts"]) / 1000 <= SD_RESET_MAX_GAP_H * 3600 \
                and pts[i]["sd_pct"] <= SD_RESET_LAND:
            start = pts[i]["ts"] / 1000
    span = max(resets - start, 1.0)
    line = max(0.0, min(100.0, (now - start) / span * 100))
    diff = pct - line
    tier, why = "ON", ""
    elapsed_h = (now - start) / 3600
    if diff <= SD_RICH:
        tier, why = "RICH", "落後理想線 %d 點" % -diff
    if diff >= SD_TIGHT:
        tier, why = "TIGHT", "超前理想線 %d 點" % diff
    if elapsed_h >= SD_PROJ_MIN_H and tier != "TIGHT":
        rate = pct / (now - start)   # %/s, whole-span average
        t0 = max(start, now - SD_RECENT_H * 3600)
        recent = [s for s in pts if s["ts"] / 1000 >= t0]
        if recent and (now - recent[0]["ts"] / 1000) >= SD_PROJ_MIN_H * 3600:
            rate = max(rate, (pct - recent[0]["sd_pct"]) / (now - recent[0]["ts"] / 1000))
        if rate > 0:
            full = now + (100 - pct) / rate
            if full <= resets - SD_TIGHT_HOURS * 3600:
                tier, why = "TIGHT", "照目前速度 %s 就用滿（重置前 %d 小時）" % (clock(full), (resets - full) / 3600)
    return {"pct": float(pct), "line": line, "tier": tier, "why": why, "start": start, "resets": resets}


def seven_day_main(d, now, as_json):
    """Verdict for a plan without a 5h cap: reset / ON / RICH = GO, TIGHT = PACE, >= SD_BINDING = STOP."""
    t = seven_day_tier(d["seven_day"], now)
    if now >= t["resets"]:
        verdict, code, why = "GO", 0, t["why"]
    elif t["pct"] >= SD_BINDING:
        verdict, code = "STOP", 2
        why = "7d 已用 %d%%（≥ %d%%），%s 才重置，用滿就整週不能用：先停新派工" % (t["pct"], SD_BINDING, clock(t["resets"]))
    elif t["tier"] == "TIGHT":
        verdict, code = "PACE", 1
        why = "7d %d%%／線 %d%%／TIGHT（%s）" % (round(t["pct"]), round(t["line"]), t["why"])
    else:
        verdict, code = "GO", 0
        why = "7d %d%%／線 %d%%／%s，7d 不是限制" % (round(t["pct"]), round(t["line"]), t["tier"])
    if as_json:
        print(json.dumps({"now": clock(now), "plan": "no_five_hour", "note": NO5H_NOTE,
                          "seven_day": {"pct": t["pct"], "line": round(t["line"], 1), "tier": t["tier"],
                                        "why": t["why"], "resets_at": clock(t["resets"])},
                          "reason": why, "verdict": verdict}, ensure_ascii=False))
    else:
        print("%s — %s：%s" % (verdict, NO5H_NOTE, why))
    return code


def main():
    if "--ratio" in sys.argv:
        return estimate_ratio()
    as_json = "--json" in sys.argv
    now = NOW
    try:
        d = json.load(open(LIMITS))
    except Exception:
        print("NO-DATA: limits.json unreadable — no statusline has rendered yet. "
              "Treat as unknown; do NOT invent numbers.")
        return 3

    if no_five_hour_plan(d, now):
        return seven_day_main(d, now, as_json)

    out = {"now": clock(now)}
    fh = d.get("five_hour") or {}
    pct, resets = fh.get("used_percentage"), fh.get("resets_at")

    # ---- 5h window ----
    if pct is None or not resets:
        print("NO-DATA: limits.json has no five_hour block.")
        return 3
    if now >= resets:
        out["five_hour"] = {"state": "RESET", "note": "window reset at %s; stale file still shows %d%%" % (clock(resets), pct)}
        out["verdict"] = "GO"
        line = ("GO — 5h window ALREADY RESET at %s (the %d%% in limits.json is stale pre-reset data; "
                "actual usage ~0%%). Fresh numbers appear after the next interactive turn. Full window available."
                % (clock(resets), pct))
        print(json.dumps(out) if as_json else line)
        return 0

    remain_min = int((resets - now) / 60)
    out["five_hour"] = {"pct": pct, "resets_at": clock(resets), "remain_min": remain_min}

    # ---- 7d window ----
    sd = d.get("seven_day") or {}
    sd_pct, sd_resets = sd.get("used_percentage"), sd.get("resets_at")
    sd_note = None
    sd_binding = False
    if sd_pct is not None and sd_resets:
        if now >= sd_resets:
            sd_note = "7d window already reset (%s) — stale number, ignore" % clock(sd_resets)
        elif sd_resets <= resets:
            sd_note = ("7d %d%% but it resets at %s, BEFORE the current 5h window ends (%s) — "
                       "NOT a constraint, IGNORE it" % (sd_pct, clock(sd_resets), clock(resets)))
        else:
            sd_binding = sd_pct >= 95
            sd_note = "7d %d%% (resets %s)%s" % (
                sd_pct, clock(sd_resets),
                " — BINDING, near cap" if sd_binding else " — not near cap, ignore")
    out["seven_day"] = {"note": sd_note, "binding": sd_binding}

    # ---- pace + projection ----
    window_start = resets - 5 * 3600
    elapsed_min = max((now - window_start) / 60, 1.0)
    elapsed_pct = elapsed_min / 300 * 100
    pace = round(pct / elapsed_pct, 2)
    out["five_hour"].update(elapsed_pct=round(elapsed_pct), pace=pace)
    avg_rate = pct / elapsed_min  # %/min over the whole window so far
    projected = round(pct + avg_rate * remain_min)
    recent_rate = None
    try:
        pts = []
        with open(HISTORY) as f:
            for line in f:
                try:
                    s = json.loads(line)
                except Exception:
                    continue
                t = s.get("ts", 0) / 1000
                if max(window_start, now - 1800) <= t <= now and s.get("pct") is not None:
                    pts.append((t / 60, s["pct"]))
        span = (pts[-1][0] - pts[0][0]) if pts else 0
        if len(pts) >= 4 and span >= 15:
            mt = sum(t for t, _ in pts) / len(pts); mp = sum(p for _, p in pts) / len(pts)
            var = sum((t - mt) ** 2 for t, _ in pts)
            recent_rate = sum((t - mt) * (p - mp) for t, p in pts) / var  # least-squares %/min
            if recent_rate > 0:
                p_recent = pct + recent_rate * min(remain_min, span) + avg_rate * max(0, remain_min - span)
                projected = max(projected, round(p_recent))
    except Exception:
        pass
    out["projected_at_reset"] = projected
    burst = recent_rate is not None and recent_rate > avg_rate * 1.5 and projected >= 100
    early = elapsed_min < EARLY_MIN  # too few minutes in for a rate to mean anything
    proj_over = projected >= 100 and pace >= 0.9 and not early

    # ---- verdict ----
    # Near the reset the stakes shrink: hitting the cap only pauses work for the
    # few minutes until the window turns over, so thresholds soften one level.
    # why = the core reason; tail = optional detail printed AFTER the [7d: ...]
    # note, so callers that truncate the line (e.g. to 200 chars) keep it.
    near_reset = remain_min <= NEAR_RESET
    tail = ""
    if pct >= HARD and near_reset:
        verdict, code = "PACE", 1
        why = ("5h at %d%% but window resets in %d min (%s) — worst case is a short pause until reset, "
               "nothing lost" % (pct, remain_min, clock(resets)))
        tail = "No wrap-up; just don't dispatch work sized to need more headroom than that"
    elif pct >= HARD:
        verdict, code = "STOP", 2
        why = "5h at %d%% ≥ hard %d%% — wrap up now, schedule one-shot resume after %s" % (pct, HARD, clock(resets))
    elif (pct >= SOFT or proj_over) and near_reset:
        verdict, code = "GO", 0
        why = ("5h at %d%% but window resets in %d min (%s) — near-reset exemption: cap risk only costs "
               "a brief pause, work normally" % (pct, remain_min, clock(resets)))
    elif pct >= SOFT or proj_over:
        verdict, code = "PACE", 1
        why = "5h at %d%%" % pct
        if pct < SOFT:
            why += " but projected ~%d%% at reset (pace %.2f)" % (projected, pace)
        why += " — finish in-flight work, dispatch new waves cautiously"
    else:
        verdict, code = "GO", 0
        why = "5h at %d%%, %d min left, %s pace (%.2f = %d%% used / %d%% elapsed), projected ~%d%% at reset" % (
            pct, remain_min, "behind" if pace < 1 else "ahead of", pace, pct, round(elapsed_pct), projected)
        if early and projected >= 100:
            tail = "window only %d min old — projection not acted on yet" % elapsed_min
        elif burst:
            tail = "recent burst %.2f%%/min (window avg %.2f), not acted on while behind pace" % (recent_rate, avg_rate)
        elif projected < 90:
            tail = "headroom available, can dispatch more"
    if sd_binding:
        tail += ("; " if tail else "") + "CAUTION: 7d is binding"

    out["verdict"] = verdict
    line = "%s — %s. [7d: %s]%s (projection overestimates right after a dispatch burst; %d%% STOP still rules)" % (
        verdict, why, sd_note or "no data", (" " + tail + ".") if tail else "", HARD)
    print(json.dumps(out) if as_json else line)
    return code


if __name__ == "__main__":
    sys.exit(main())
