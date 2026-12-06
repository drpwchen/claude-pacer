#!/usr/bin/env node
'use strict';
// claude-pacer statusline — usage / context / topic statusline for Claude Code.
// Shows: [topic] | context window % | 5h usage | 7d usage, as numbers or bars.
// Side effect: persists limits.json + limits-history.jsonl for budget-guard.cjs
// and usage_verdict.py.
//
// Config: <state-dir>/config.json (see config.example.json). CLI flags override.
// State dir: --dir <path> > $CLAUDE_PACER_DIR > ~/.claude/claude-pacer

const fs = require('fs');
const path = require('path');

// ---------- args / config ----------
const argv = process.argv.slice(2);
function hasFlag(f) { return argv.includes(f); }
function argValue(f) { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; }

const HOME = process.env.HOME || process.env.USERPROFILE;
const DIR = argValue('--dir') || process.env.CLAUDE_PACER_DIR || path.join(HOME, '.claude', 'claude-pacer');
const LIMITS_FILE = path.join(DIR, 'limits.json');
const HISTORY_FILE = path.join(DIR, 'limits-history.jsonl');
const TOPIC_CACHE = path.join(DIR, 'topics.json');

const DEFAULTS = {
  display: 'bar',      // 'bar' | 'number'
  topic: true,         // show conversation topic (session title / summary / first prompt)
  context: true,       // show context-window fullness
  context_display: 'tokens', // 'tokens' = tokens in context (63k) | 'pct' = Claude Code's used_percentage
  context_yellow: 200000, // tokens: turn yellow at this many tokens (null = color by used_percentage)
  context_red: 400000,    // tokens: turn red at this many tokens
  labels: 'en',        // 'en' | 'zh'
  model: true,         // show model + reasoning effort (rightmost)
  topic_chars: 20,
  bar_width: 6,
  width: null,         // terminal columns; null = auto-detect
  tier: 'auto',        // 'auto' | 'full' | 'compact' | 'minimal' — force a layout
  wrap: 'auto',        // 'auto' = spill onto a second line instead of degrading | 'never' = one line
  reserve: 4,          // columns Claude Code keeps for itself (2 indent + 2 right margin); add your statusLine.padding
};
function readJson(f, fb) { try { return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch { return fb; } }
const cfg = Object.assign({}, DEFAULTS, readJson(path.join(DIR, 'config.json'), {}));
if (hasFlag('--bar')) cfg.display = 'bar';
if (hasFlag('--number')) cfg.display = 'number';
if (hasFlag('--topic')) cfg.topic = true;
if (hasFlag('--no-topic')) cfg.topic = false;
if (hasFlag('--context')) cfg.context = true;
if (hasFlag('--no-context')) cfg.context = false;
if (argValue('--context-display')) cfg.context_display = argValue('--context-display');
if (argValue('--width')) cfg.width = parseInt(argValue('--width'), 10) || null;
if (argValue('--tier')) cfg.tier = argValue('--tier');
if (argValue('--wrap')) cfg.wrap = argValue('--wrap');
if (hasFlag('--no-wrap')) cfg.wrap = 'never';
if (argValue('--reserve') !== null) { const r = parseInt(argValue('--reserve'), 10); if (r >= 0) cfg.reserve = r; }

// ---------- rendering helpers ----------
const RESET = '\x1b[0m', DIM = '\x1b[2m', BOLD = '\x1b[1m';
const GREEN = '\x1b[32m', YELLOW = '\x1b[33m', RED = '\x1b[31;1m', CYAN = '\x1b[36m';

function pctColor(p) { return p >= 90 ? RED : p >= 70 ? YELLOW : GREEN; }

function fmtDur(ms) {
  if (ms <= 0) return '0m';
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${String(mm).padStart(2, '0')}m`;
  return `${mm}m`;
}

// Display width of a rendered string: ANSI codes are free, CJK chars count 2.
function plainWidth(s) {
  const p = s.replace(/\x1b\[[0-9;]*m/g, '');
  let w = 0;
  for (const ch of p) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return w;
}

// Usage bar with an optional elapsed-time marker (┃): if the filled part has
// passed the marker you are burning faster than the clock. The marker is
// INSERTED BETWEEN cells (bar becomes w+1 wide) so it never eats a fill cell
// and the filled proportion always reads true.
function bar(pct, timePct, w) {
  const filled = Math.max(0, Math.min(w, Math.round(pct / 100 * w)));
  const marker = typeof timePct === 'number'
    ? Math.max(0, Math.min(w, Math.round(timePct / 100 * w))) : -1;
  let out = '';
  for (let i = 0; i <= w; i++) {
    if (i === marker) out += '┃';                       // normal color, stands out on both zones
    if (i < w) out += i < filled ? `${pctColor(pct)}▓${RESET}` : `${DIM}░${RESET}`;
  }
  return out;
}

// level 0 = full, 1 = compact, 2 = minimal (auto-degrades until it fits)
function windowPart(label, win, windowMs, now, level) {
  if (!win || typeof win.used_percentage !== 'number') return level > 0 ? `${DIM}${label}–${RESET}` : `${DIM}${label} –${RESET}`;
  const pct = Math.round(win.used_percentage);
  const remainMs = win.resets_at * 1000 - now;
  const timePct = Math.max(0, Math.min(100, Math.round(100 * (1 - remainMs / windowMs))));
  const c = pctColor(pct);
  const sp = level > 0 ? '' : ' ';
  if (cfg.display === 'bar') {
    if (level >= 2) return `${BOLD}${label}${RESET}${c}${pct}%${RESET}`;
    // compact: the bar already shows usage — pair it with remaining time,
    // which the bar can't show (marker dropped: 4 cells too coarse for it)
    if (level === 1) return `${BOLD}${label}${RESET}${bar(pct, null, 4)}${DIM}${fmtDur(remainMs)}${RESET}`;
    const b = bar(pct, timePct, cfg.bar_width);
    return `${BOLD}${label}${RESET} ${b} ${c}${pct}%${RESET}${DIM}·${fmtDur(remainMs)}${RESET}`;
  }
  const zh = cfg.labels === 'zh';
  if (level >= 2) return `${BOLD}${label}${RESET}${c}${pct}%${RESET}`;
  if (level === 1) return `${BOLD}${label}${RESET}${c}${pct}%${RESET}${DIM}·${fmtDur(remainMs)}${RESET}`;
  const rem = zh ? `剩${fmtDur(remainMs)}` : `${fmtDur(remainMs)} left`;
  const t = zh ? `時${timePct}%` : `t${timePct}%`;
  return `${BOLD}${label}${RESET} ${c}${pct}%${RESET}${DIM}·${rem}·${t}${RESET}`;
}

// 63k / 8.2k / 1.2M — tokens in the context window.
function fmtTokens(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

// Claude Code's used_percentage is measured against the auto-compact threshold
// (autoCompactWindow), not context_window_size: 63k of a 1M window with
// autoCompactWindow 433000 reports 14%, not 6%. So the percentage answers "how
// close is compaction", and 'tokens' mode shows the absolute count instead (no
// bar: a bar would have to fill toward one of those two denominators).
function contextPart(cw, level) {
  let pct = cw && typeof cw.used_percentage === 'number' ? cw.used_percentage : null;
  let tokens = null;
  if (cw && cw.current_usage && typeof cw.current_usage === 'object') {
    const u = cw.current_usage;
    tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  }
  if (pct === null && tokens !== null && cw.context_window_size) pct = 100 * tokens / cw.context_window_size;
  const label = level >= 2 ? 'C' : 'Ctx';
  if (pct === null && tokens === null) return `${DIM}${label}–${RESET}`;
  if (pct !== null) pct = Math.round(pct);
  const sep = level === 0 ? ' ' : '';
  if (cfg.context_display !== 'pct' && tokens !== null) {
    const y = cfg.context_yellow, r = cfg.context_red;
    let color;
    if (typeof y === 'number' || typeof r === 'number')
      color = typeof r === 'number' && tokens >= r ? RED : typeof y === 'number' && tokens >= y ? YELLOW : GREEN;
    else color = pct !== null ? pctColor(pct) : GREEN;
    return `${BOLD}${label}${RESET}${sep}${color}${fmtTokens(tokens)}${RESET}`;
  }
  if (pct === null) return `${DIM}${label}–${RESET}`;
  if (cfg.display === 'bar' && level === 0) return `${BOLD}${label}${RESET} ${bar(pct, null, cfg.bar_width)} ${pctColor(pct)}${pct}%${RESET}`;
  return `${BOLD}${label}${RESET}${sep}${pctColor(pct)}${pct}%${RESET}`;
}

const EFFORT_ABBR = { low: 'lo', medium: 'med', high: 'hi', xhigh: 'xhi', max: 'max' };
function modelPart(input, level) {
  const name = input.model && (input.model.display_name || input.model.id);
  if (!name) return null;
  const eff = input.effort && input.effort.level;
  if (level >= 2) { // initials: "Fable 5" → F5, "Opus 4.8" → O4.8
    const short = name.split(/\s+/).map(w => (/^[\d.]/.test(w) ? w : w[0])).join('');
    return `${DIM}${short}${eff ? '·' + (EFFORT_ABBR[eff] || eff) : ''}${RESET}`;
  }
  const n = level === 1 ? name.replace(/ /g, '') : name;
  return `${DIM}${n}${eff ? '·' + (level === 1 ? (EFFORT_ABBR[eff] || eff) : eff) : ''}${RESET}`;
}

// ---------- topic ----------
// Priority: session_name (Claude Code's own AI-generated/renamed title)
//         > latest summary entry in the transcript (written on compaction)
//         > first real user prompt (fallback; re-checked every 5 min for upgrades)
function truncate(text, max) {
  max = max || cfg.topic_chars;
  let t = text.replace(/\s+/g, ' ').trim();
  // CJK titles don't need spaces — drop them all to save width
  if (/[　-鿿가-힣豈-﫿]/.test(t)) t = t.replace(/ /g, '');
  const chars = Array.from(t);
  return chars.slice(0, max).join('') + (chars.length > max ? '…' : '');
}

function extractFromTranscript(transcriptPath) {
  let head = '', tail = '';
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    head = buf.toString('utf-8', 0, n);
    if (size > buf.length) {
      const n2 = fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
      tail = buf.toString('utf-8', 0, n2);
    }
    fs.closeSync(fd);
  } catch { return null; }
  let summary = null, firstPrompt = null;
  for (const chunk of [head, tail]) {
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      let obj; try { obj = JSON.parse(line); } catch { continue; }
      if (obj.type === 'summary' && typeof obj.summary === 'string' && obj.summary.trim()) {
        summary = obj.summary; // keep the last one seen
        continue;
      }
      if (firstPrompt || obj.type !== 'user' || obj.isMeta) continue;
      const c = obj.message && obj.message.content;
      let text = null;
      if (typeof c === 'string') text = c;
      else if (Array.isArray(c)) {
        const t = c.find(p => p.type === 'text' && typeof p.text === 'string');
        if (t) text = t.text;
      }
      if (!text) continue;
      if (/<command-name>|<local-command|<system-reminder|^Caveat:/m.test(text)) continue;
      if (!text.trim()) continue;
      firstPrompt = text;
    }
  }
  if (summary) return { topic: truncate(summary), src: 'summary' };
  if (firstPrompt) return { topic: truncate(firstPrompt), src: 'prompt' };
  return null;
}

function getTopic(input) {
  if (typeof input.session_name === 'string' && input.session_name.trim()) {
    return truncate(input.session_name);
  }
  const sid = input.session_id;
  if (!sid || !input.transcript_path) return null;
  const cache = readJson(TOPIC_CACHE, {});
  const hit = cache[sid];
  // summary topics are final; prompt-derived ones re-check every 5 min for a summary upgrade
  if (hit && hit.topic && (hit.src === 'summary' || Date.now() - hit.ts < 5 * 60 * 1000)) return hit.topic;
  const found = extractFromTranscript(input.transcript_path);
  if (found) {
    cache[sid] = { topic: found.topic, src: found.src, ts: Date.now() };
    const cutoff = Date.now() - 48 * 3600 * 1000;
    for (const k of Object.keys(cache)) if (cache[k].ts < cutoff) delete cache[k];
    try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(TOPIC_CACHE, JSON.stringify(cache)); } catch {}
    return found.topic;
  }
  return hit && hit.topic || null;
}

// ---------- persistence for budget-guard / usage_verdict ----------
function persist(rl, model, now) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const data = JSON.stringify({ ts: now, five_hour: rl.five_hour || null, seven_day: rl.seven_day || null });
    const tmp = path.join(DIR, `limits.${process.pid}.tmp`);
    fs.writeFileSync(tmp, data);
    try { fs.renameSync(tmp, LIMITS_FILE); }
    catch { // Windows rename-over-locked-file can fail — write direct, drop the tmp
      try { fs.writeFileSync(LIMITS_FILE, data); } catch {}
      try { fs.unlinkSync(tmp); } catch {}
    }
  } catch {}
  try { // burn-rate sample, throttled to ~1 per 2 min, auto-trimmed
    // Plans without a 5h cap (five_hour null/absent) still get 7d samples: pct/resets_at are
    // simply omitted. Readers key on sd_pct or skip pct == null.
    const has5h = !!rl.five_hour && typeof rl.five_hour.used_percentage === 'number';
    const has7d = !!rl.seven_day && typeof rl.seven_day.used_percentage === 'number';
    if (!has5h && !has7d) return;
    let stale = true;
    try { stale = now - fs.statSync(HISTORY_FILE).mtimeMs > 120000; } catch {}
    if (!stale) return;
    try {
      if (fs.statSync(HISTORY_FILE).size > 256 * 1024) {
        const lines = fs.readFileSync(HISTORY_FILE, 'utf-8').split('\n');
        fs.writeFileSync(HISTORY_FILE, lines.slice(Math.floor(lines.length / 2)).join('\n'));
      }
    } catch {}
    const sample = has5h ? { ts: now, pct: rl.five_hour.used_percentage, resets_at: rl.five_hour.resets_at } : { ts: now };
    if (model && model.id) sample.model = model.id; // this session's model only — burn may come from other sessions
    if (has7d) {
      sample.sd_pct = rl.seven_day.used_percentage;
      sample.sd_resets = rl.seven_day.resets_at;
    }
    fs.appendFileSync(HISTORY_FILE, JSON.stringify(sample) + '\n');
  } catch {}
}

// ---------- main ----------
// keys: which segments to include (default all) — lets render() split them
// over two lines.
const SEGMENTS = ['topic', '5h', '7d', 'ctx', 'model'];
function buildLine(input, now, topic, level, topicMax, keys) {
  keys = keys || SEGMENTS;
  const rl = input.rate_limits || {};
  const parts = [];
  if (topic && keys.includes('topic')) parts.push(`${CYAN}${truncate(topic, topicMax || (level > 0 ? 10 : cfg.topic_chars))}${RESET}`);
  // A plan without a 5h cap sends seven_day but no five_hour (absent or null): hide the 5h
  // segment instead of a permanent "5h –". No rate_limits at all (first render) keeps the dash.
  const no5h = rl.five_hour == null && !!rl.seven_day && typeof rl.seven_day.used_percentage === 'number';
  if (keys.includes('5h') && !no5h) parts.push(windowPart('5h', rl.five_hour, 5 * 3600 * 1000, now, level));
  if (keys.includes('7d')) parts.push(windowPart('7d', rl.seven_day, 7 * 24 * 3600 * 1000, now, level));
  if (cfg.context && keys.includes('ctx')) parts.push(contextPart(input.context_window, level));
  if (cfg.model && keys.includes('model')) { const m = modelPart(input, level); if (m) parts.push(m); } // rightmost
  return parts.join(level > 0 ? `${DIM}│${RESET}` : ` ${DIM}│${RESET} `);
}

// Terminal width. Claude Code ≥2.1.153 sets $COLUMNS for the statusline
// process (official path). Fallbacks: stdout.columns (if a TTY), then probing
// the attached console (mode con / stty via /dev/tty), cached 15 s.
// Unknown width → null → NO degradation (full layout).
function probeTerminal() {
  const cacheFile = path.join(DIR, 'width.json');
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
    if (Date.now() - c.ts < 15000) return c.w; // may be null (probe known to fail)
  } catch {}
  let w = null;
  try {
    const { execSync } = require('child_process');
    if (process.platform === 'win32') {
      const out = execSync('mode con', { timeout: 1500, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }).toString();
      const nums = out.match(/\d+/g); // lines, columns, ... (locale-proof: order is fixed)
      if (nums && nums.length >= 2) w = parseInt(nums[1], 10) || null;
    } else {
      // stdio silences the child's stderr: execSync inherits it by default, so a
      // missing controlling tty would print "/dev/tty: Device not configured"
      // into the user's terminal on every probe (macOS/Linux).
      const out = execSync('stty size < /dev/tty', { timeout: 1500, shell: '/bin/sh', stdio: ['pipe', 'pipe', 'ignore'] }).toString();
      const m = out.trim().split(/\s+/); // "rows cols"
      if (m.length === 2) w = parseInt(m[1], 10) || null;
    }
  } catch {}
  try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ w, ts: Date.now() })); } catch {}
  return w;
}

function detectWidth() {
  if (cfg.width) return cfg.width;
  const env = parseInt(process.env.COLUMNS, 10);
  if (env > 0) return env;
  if (process.stdout.columns) return process.stdout.columns;
  return probeTerminal();
}

const TIERS = { full: 0, compact: 1, minimal: 2 };

function render(input, opts) {
  const pinned = parseFloat(process.env.USAGE_VERDICT_NOW); // epoch seconds, tests only
  const now = pinned > 0 ? Math.round(pinned * 1000) : Date.now();
  if (!opts || !opts.demo) persist(input.rate_limits || {}, input.model, now);
  const topic = cfg.topic ? ((opts && opts.demo) ? input.session_name : getTopic(input)) : null;
  if (cfg.tier in TIERS) return buildLine(input, now, topic, TIERS[cfg.tier]);
  const width = (opts && opts.width) || detectWidth();
  // Claude Code indents the row and keeps a right margin, so a line exactly
  // $COLUMNS wide gets cut ("Opus 5.5·me…"). Fit to what is actually visible.
  const reserve = Number.isFinite(cfg.reserve) && cfg.reserve >= 0 ? cfg.reserve : DEFAULTS.reserve;
  const budget = width ? Math.max(1, width - reserve) : null;

  // One line first, degrading only as far as a shorter topic. If even that
  // doesn't fit and wrap is on, spill onto a second line (Ctx + model, then
  // 7d too) instead of compacting; each line then degrades on its own.
  let groups = [fitGroup(input, now, topic, SEGMENTS, budget)];
  if (budget && groups[0].level > 0 && cfg.wrap !== 'never') {
    let best = null;
    for (const layout of WRAP_LAYOUTS) {
      const g = layout.map(keys => fitGroup(input, now, topic, keys, budget)).filter(x => x.line);
      if (g.length < 2) continue; // nothing to move down (ctx/model hidden)
      const score = g.reduce((s, x) => s + x.level * 10 + x.step, 0);
      if (!best || score < best.score) best = { g, score };
      if (g.every(x => x.level === 0)) break;
    }
    if (best) groups = best.g;
  }
  const lines = groups.map(x => x.line);
  if (!opts || !opts.demo) { // diagnostics: which width source won, which tier rendered
    try {
      fs.writeFileSync(path.join(DIR, 'width-last.json'), JSON.stringify({
        ts: now, used: width || null, reserve, budget, level: Math.max(...groups.map(x => x.level)),
        lines: lines.length,
        cfg_width: cfg.width || null,
        COLUMNS: process.env.COLUMNS || null,
        stdout_columns: process.stdout.columns || null,
        line_width: Math.max(...lines.map(plainWidth)),
      }));
    } catch {}
  }
  return lines.join('\n');
}

// degrade gently: full → full with a shorter topic → compact → minimal
const STEPS = [
  { level: 0, t: null }, { level: 0, t: 8 },
  { level: 1, t: 8 }, { level: 2, t: 8 },
];
// second-line candidates, in order of preference
const WRAP_LAYOUTS = [
  [['topic', '5h', '7d'], ['ctx', 'model']],
  [['topic', '5h'], ['7d', 'ctx', 'model']],
];

// Render one group of segments at the richest step that fits the budget
// (unknown budget → full, never degrade on a guess).
function fitGroup(input, now, topic, keys, budget) {
  let step = 0;
  let line = buildLine(input, now, topic, STEPS[0].level, STEPS[0].t, keys);
  while (budget && step < STEPS.length - 1 && plainWidth(line) > budget) {
    step++;
    line = buildLine(input, now, topic, STEPS[step].level, STEPS[step].t, keys);
  }
  return { line, step, level: STEPS[step].level };
}

function demo() {
  const now = Math.floor(Date.now() / 1000);
  const input = {
    session_name: 'Refactor auth middleware',
    model: { display_name: 'Fable 5' },
    effort: { level: 'high' },
    context_window: { used_percentage: 34, context_window_size: 1000000,
      current_usage: { input_tokens: 2, cache_read_input_tokens: 146000, cache_creation_input_tokens: 1200 } },
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: now + 2.9 * 3600 },
      seven_day: { used_percentage: 71, resets_at: now + 3.2 * 24 * 3600 },
    },
  };
  const hot = JSON.parse(JSON.stringify(input));
  hot.context_window.used_percentage = 82;
  hot.context_window.current_usage.cache_read_input_tokens = 352000;
  hot.rate_limits.five_hour.used_percentage = 91;
  hot.rate_limits.five_hour.resets_at = now + 0.7 * 3600;
  const wrapMode = cfg.wrap;
  for (const wrap of ['auto', 'never']) {
    cfg.wrap = wrap;
    for (const display of ['bar', 'number']) {
      cfg.display = display;
      for (const [name, width] of [['wide  ', 999], ['medium', 60], ['narrow', 40]]) {
        const head = `  ${display} ${name} wrap=${wrap.padEnd(5)}  `;
        console.log(head + render(input, { demo: true, width }).split('\n').join('\n' + ' '.repeat(head.length)));
      }
    }
  }
  cfg.wrap = wrapMode;
  cfg.display = 'bar';
  console.log('  near cap     ' + render(hot, { demo: true, width: 999 }));
}

function main() {
  if (hasFlag('--demo')) return demo();
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf-8')); } catch { return; }
  process.stdout.write(render(input));
}

try { main(); } catch {}
