#!/usr/bin/env node
// Trade logger for the trading brain: log each trade with its setup rule and
// reason, then check the win rate against break-even. No dependencies.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { loadCalendar, eventsFor, formatEvent, pairCurrencies, describeMarket } from './market.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const CSV_PATH = process.env.TRADES_CSV || join(ROOT, 'data', 'trades.csv');
const CALENDAR_CACHE = join(ROOT, 'data', '.calendar-cache.json');
const NEWS_BUFFER_MIN = 15; // no entries this close before a high-impact release
const COLUMNS = ['id', 'account', 'date', 'time', 'pair', 'otc', 'direction', 'stake', 'payout_pct',
  'expiry_min', 'candle_min', 'rule', 'trend', 'stoch', 'rsi', 'entry_price', 'result', 'profit', 'reason'];
const MIN_SAMPLE = 50;
// Your standard binary setup: 30-minute expiry on 1-minute candles.
const DEFAULT_EXPIRY_MIN = '30';
const DEFAULT_CANDLE_MIN = '1';
const DEFAULT_STAKE = '1';

const RULES = {
  pullback: 'Trend pullback: buy the dip to the red MA in an uptrend (or sell the rally in a downtrend), Stochastic near 20 (or 80)',
  breakout: 'Candle close through support/resistance or the red MA, ideally after a rejected retest',
  'range-edge': 'Trade off the edge of a clear range, never the middle',
  reversal: 'Double top/bottom or failed breakout',
  other: 'Anything else (say why in the reason)',
};

const USAGE = `Usage: node trades.mjs <command> [options]

Commands:
  add                       Log a trade. Prompts for anything not given as a flag.
      --account demo|real  --pair EUR/USD  --otc yes|no  --dir BUY|SELL
      --stake 1  --payout 92  --rule <rule>  --entry 1.0857
      --trend up|down|sideways  --stoch low|mid|high or 0-100  --rsi low|mid|high or 0-100
      --reason "..."  --result WIN|LOSS|DRAW (leave out while the trade is open)
      --expiry 30  --candles 1 (minutes; defaults are your standard setup)
      --date YYYY-MM-DD  --time HH:MM (default: now)
  result <id> WIN|LOSS|DRAW Record the outcome of a trade.
  open                      Show trades that have no result yet.
  list [--last 10]          Show the most recent trades.
  stats                     Win rate against break-even.
      --by account|rule|trend|stoch|rsi|pair|direction|payout|otc|hour  (default: account)
      --account demo|real  --otc yes|no  --rule <rule>  --pair EUR/USD  --since YYYY-MM-DD
  rules                     List the setup rules.
  news [--pair EUR/USD] [--hours 24] [--impact low|medium|high]
                            Upcoming economic events (this week's calendar).
  market [--pair EUR/USD]   Which sessions are open, and high-impact news in the next 2 hours.
`;

// ---------- CSV ----------

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f !== ''));
}

const csvField = v => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

function load() {
  if (!existsSync(CSV_PATH)) return [];
  const [header = [], ...body] = parseCsv(readFileSync(CSV_PATH, 'utf8'));
  return body.map(r => Object.fromEntries(COLUMNS.map(c => [c, r[header.indexOf(c)] ?? ''])));
}

function save(trades) {
  mkdirSync(dirname(CSV_PATH), { recursive: true });
  const lines = [COLUMNS.join(','), ...trades.map(t => COLUMNS.map(c => csvField(t[c] ?? '')).join(','))];
  writeFileSync(CSV_PATH, lines.join('\n') + '\n');
}

// ---------- Maths ----------

const round2 = x => Math.round(x * 100) / 100;
const breakEven = payoutPct => 1 / (1 + Number(payoutPct) / 100);
const pct = x => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '-');
const money = x => `${x < 0 ? '-' : '+'}$${Math.abs(x).toFixed(2)}`;

function profitOf(t) {
  if (t.result === 'WIN') return String(round2(Number(t.stake) * Number(t.payout_pct) / 100));
  if (t.result === 'LOSS') return String(round2(-Number(t.stake)));
  if (t.result === 'DRAW') return '0';
  return '';
}

// 95% Wilson score interval: where the true win rate probably lies, given n trades.
function wilson(k, n, z = 1.96) {
  if (!n) return [NaN, NaN];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n);
  const m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}

function summarise(ts) {
  const decided = ts.filter(t => t.result === 'WIN' || t.result === 'LOSS');
  const n = decided.length;
  const wins = decided.filter(t => t.result === 'WIN').length;
  const avgPayout = n ? decided.reduce((s, t) => s + Number(t.payout_pct), 0) / n : NaN;
  const [lo, hi] = wilson(wins, n);
  return {
    n, wins, losses: n - wins,
    draws: ts.filter(t => t.result === 'DRAW').length,
    net: round2(ts.reduce((s, t) => s + (Number(t.profit) || 0), 0)),
    wr: n ? wins / n : NaN,
    be: breakEven(avgPayout),
    lo, hi,
  };
}

function verdict(s) {
  if (!s.n) return 'No finished trades yet.';
  if (s.n < MIN_SAMPLE) return `Too few trades to judge: ${s.n} of ${MIN_SAMPLE}. Keep logging.`;
  if (s.lo > s.be) return 'The win rate beats break-even even at the low end of the range: the edge looks real.';
  if (s.wr > s.be) return 'Above break-even, but the range still includes a losing win rate. Keep logging.';
  return 'Below break-even: this is losing money.';
}

// ---------- Input parsing ----------

function oneOf(v, allowed, label) {
  const hit = allowed.find(a => a.toLowerCase() === String(v).trim().toLowerCase());
  if (!hit) throw new Error(`${label} must be one of: ${allowed.join(', ')}`);
  return hit;
}

function positive(v, label, max = Infinity) {
  const n = Number(String(v).trim());
  if (!String(v).trim() || !Number.isFinite(n) || n <= 0 || n > max) {
    throw new Error(`${label} must be a number above 0${max < Infinity ? ` and at most ${max}` : ''}`);
  }
  return String(n);
}

function parseResult(v) {
  const r = { w: 'WIN', win: 'WIN', l: 'LOSS', loss: 'LOSS', lose: 'LOSS', d: 'DRAW', draw: 'DRAW', tie: 'DRAW' }[String(v ?? '').trim().toLowerCase()];
  if (!r) throw new Error('Result must be WIN, LOSS or DRAW');
  return r;
}

// Stochastic/RSI reading -> zone. Accepts a word or the indicator value.
function zone(v, label, lo, hi) {
  const s = String(v).trim().toLowerCase();
  if (!s) return '';
  if (['low', 'mid', 'high'].includes(s)) return s;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`${label} must be low, mid, high or a value from 0 to 100`);
  return n <= lo ? 'low' : n >= hi ? 'high' : 'mid';
}

function parseTrend(v) {
  const s = String(v).trim().toLowerCase();
  if (!s) return '';
  const t = { u: 'up', up: 'up', d: 'down', down: 'down', s: 'sideways', side: 'sideways', sideways: 'sideways', flat: 'sideways', range: 'sideways' }[s];
  if (!t) throw new Error('Trend must be up, down or sideways');
  return t;
}

const pad2 = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const nowTime = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

// Flag name -> column name, where they differ.
const ALIASES = { dir: 'direction', payout: 'payout_pct', expiry: 'expiry_min', candles: 'candle_min', entry: 'entry_price' };
const flagFor = key => Object.keys(ALIASES).find(k => ALIASES[k] === key) || key;

// Fields asked for by `add`, in order. A field with no `def` is required.
const FIELDS = [
  { key: 'account', label: 'Account (demo/real)', def: (c, last) => last?.account || 'demo',
    parse: v => oneOf(v, ['demo', 'real'], 'Account') },
  { key: 'pair', label: 'Pair (e.g. EUR/USD)',
    parse: (v, c) => {
      let p = v.trim().toUpperCase();
      if (/\s*OTC$/.test(p)) { p = p.replace(/\s*OTC$/, ''); c.pairSaidOtc = true; }
      if (!/^[A-Z0-9.]{2,10}(\/[A-Z0-9.]{2,10})?$/.test(p)) throw new Error('Pair should look like EUR/USD');
      return p;
    } },
  { key: 'otc', label: 'OTC pair? (yes/no)', def: c => (c.pairSaidOtc ? 'yes' : 'no'),
    parse: v => oneOf(v, ['yes', 'no'], 'OTC') },
  { key: 'direction', label: 'Direction (BUY/SELL)',
    parse: v => {
      const d = { b: 'BUY', buy: 'BUY', up: 'BUY', call: 'BUY', s: 'SELL', sell: 'SELL', down: 'SELL', put: 'SELL' }[v.trim().toLowerCase()];
      if (!d) throw new Error('Direction must be BUY or SELL');
      return d;
    } },
  // Always default to the base stake, so a raised stake never carries over silently.
  { key: 'stake', label: 'Stake ($)', def: () => DEFAULT_STAKE, parse: v => positive(v, 'Stake') },
  { key: 'payout_pct', label: 'Payout %', parse: v => positive(v.replace('%', ''), 'Payout', 100) },
  { key: 'expiry_min', noPrompt: true, def: () => DEFAULT_EXPIRY_MIN, parse: v => positive(v, 'Expiry') },
  { key: 'candle_min', noPrompt: true, def: () => DEFAULT_CANDLE_MIN, parse: v => positive(v, 'Candles') },
  { key: 'rule', label: `Setup rule (${Object.keys(RULES).join(' / ')})`, parse: v => oneOf(v, Object.keys(RULES), 'Rule') },
  { key: 'trend', label: 'Trend at entry (up/down/sideways, optional)', def: () => '', parse: parseTrend },
  { key: 'stoch', label: 'Stochastic at entry (low/mid/high or value, optional)', def: () => '', parse: v => zone(v, 'Stochastic', 20, 80) },
  { key: 'rsi', label: 'RSI at entry (low/mid/high or value, optional)', def: () => '', parse: v => zone(v, 'RSI', 30, 70) },
  { key: 'entry_price', label: 'Entry price (optional)', def: () => '', parse: v => (v.trim() ? positive(v, 'Entry price') : '') },
  { key: 'reason', label: 'Why this entry? (one line)',
    parse: v => { if (!v.trim()) throw new Error('Write a reason: what did you see on the chart?'); return v.trim(); } },
  { key: 'result', label: 'Result (WIN/LOSS/DRAW, blank if still open)', def: () => '', parse: v => (v.trim() ? parseResult(v) : '') },
  { key: 'date', noPrompt: true, def: () => today(),
    parse: v => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) throw new Error('Date must be YYYY-MM-DD'); return v.trim(); } },
  { key: 'time', noPrompt: true, def: () => nowTime(),
    parse: v => { if (!/^\d{2}:\d{2}$/.test(v.trim())) throw new Error('Time must be HH:MM'); return v.trim(); } },
];

// ---------- Output ----------

function printTable(headers, rows, align) {
  const cells = rows.map(r => r.map(String));
  const widths = headers.map((h, i) => Math.max(h.length, ...cells.map(r => r[i].length)));
  const line = r => r.map((c, i) => (align[i] === 'r' ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join('  ').trimEnd();
  console.log(line(headers));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  cells.forEach(r => console.log(line(r)));
}

function printTrades(ts) {
  if (!ts.length) { console.log('No trades.'); return; }
  printTable(
    ['#', 'date', 'time', 'acct', 'pair', 'otc', 'dir', 'stake', 'payout', 'rule', 'trend/stoch/rsi', 'result', 'profit'],
    ts.map(t => [t.id, t.date, t.time, t.account, t.pair, t.otc, t.direction, `$${t.stake}`, `${t.payout_pct}%`,
      t.rule || '-', [t.trend, t.stoch, t.rsi].map(x => x || '?').join('/'), t.result || 'open',
      t.profit === '' ? '' : money(Number(t.profit))]),
    'rllllllrrllrr',
  );
}

function printRules() {
  for (const [name, text] of Object.entries(RULES)) console.log(`  ${name.padEnd(11)} ${text}`);
}

// ---------- Commands ----------

async function cmdAdd(flags) {
  const trades = load();
  const last = trades.at(-1);
  const interactive = Boolean(process.stdin.isTTY);
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ctx = {};
  const trade = {};
  try {
    for (const f of FIELDS) {
      let raw = flags[f.key];
      if (f.key === 'rule' && raw === undefined && interactive) printRules();
      for (;;) {
        const def = f.def ? f.def(ctx, last) : undefined;
        if (raw === undefined) {
          if (interactive && !f.noPrompt) {
            const answer = (await rl.question(`${f.label}${def ? ` [${def}]` : ''}: `)).trim();
            raw = answer || def || '';
          } else if (def !== undefined) raw = def;
          else throw new Error(`Missing --${flagFor(f.key)}`);
        }
        try { trade[f.key] = f.parse(String(raw), ctx); break; } catch (e) {
          if (!interactive) throw e;
          console.log(`  ${e.message}`);
          raw = undefined;
        }
      }
    }
  } finally {
    rl?.close();
  }

  trade.id = String(trades.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0) + 1);
  trade.profit = profitOf(trade);

  const prev = [...trades].reverse().find(t => t.account === trade.account);
  trades.push(trade);
  save(trades);

  console.log(`Logged #${trade.id}: ${trade.account} ${trade.pair}${trade.otc === 'yes' ? ' OTC' : ''} ${trade.direction} $${trade.stake}`
    + ` at ${trade.payout_pct}% payout (break-even ${pct(breakEven(trade.payout_pct))}), ${trade.result || 'open'}.`);
  if (prev && Number(trade.stake) > Number(prev.stake)) {
    console.log(`Warning: stake $${trade.stake} is higher than your last ${trade.account} trade ($${prev.stake}). Your rule: don't raise the stake after a winning streak.`);
  }
  if (trade.otc === 'yes') console.log('Note: this is an OTC pair. You planned to switch to normal pairs.');
  else if (!trade.result) await warnAboutNews(trade);
  if (!trade.result) console.log(`When it closes: node trades.mjs result ${trade.id} WIN|LOSS|DRAW`);
}

// Warn when a high-impact release for either currency falls inside the trade's window.
async function warnAboutNews(trade) {
  const entry = new Date(`${trade.date}T${trade.time}:00`);
  const from = new Date(entry.getTime() - NEWS_BUFFER_MIN * 60000);
  const to = new Date(entry.getTime() + Number(trade.expiry_min) * 60000);
  try {
    const { events } = await loadCalendar(CALENDAR_CACHE, { timeoutMs: 5000 });
    const hits = eventsFor(events, { currencies: pairCurrencies(trade.pair), from, to, minImpact: 'High' });
    if (hits.length) {
      console.log('Warning: high-impact news inside this trade\'s window:');
      hits.forEach(e => console.log(`  ${formatEvent(e)}`));
    }
  } catch (e) {
    console.log(`(Could not check the news calendar: ${e.message})`);
  }
}

async function cmdNews(flags) {
  const hours = Number(flags.hours) || 24;
  const impact = flags.impact ? oneOf(flags.impact, ['Low', 'Medium', 'High'], 'Impact') : 'Medium';
  const now = new Date();
  const { events, stale } = await loadCalendar(CALENDAR_CACHE);
  const list = eventsFor(events, {
    currencies: flags.pair ? pairCurrencies(flags.pair) : null,
    from: now, to: new Date(now.getTime() + hours * 3600000), minImpact: impact,
  });
  if (stale) console.log('(Feed unreachable: showing the last saved calendar.)');
  console.log(`${impact}+ impact events in the next ${hours}h${flags.pair ? ` for ${flags.pair.toUpperCase()}` : ''} (your local time):`);
  if (!list.length) console.log('  none in this week\'s calendar');
  list.forEach(e => console.log(`  ${formatEvent(e)}`));
}

async function cmdMarket(flags) {
  const pair = flags.pair?.toUpperCase();
  describeMarket(pair).forEach(l => console.log(l));
  await cmdNews({ pair, hours: '2', impact: 'High' });
}

function cmdResult([id, res]) {
  if (!id) throw new Error('Usage: node trades.mjs result <id> WIN|LOSS|DRAW');
  const trades = load();
  const t = trades.find(x => x.id === String(id).replace(/^#/, ''));
  if (!t) throw new Error(`No trade #${id}`);
  const before = t.result;
  t.result = parseResult(res);
  t.profit = profitOf(t);
  save(trades);
  console.log(`#${t.id} ${t.pair} ${t.direction}: ${t.result} (${money(Number(t.profit))})${before && before !== t.result ? `, was ${before}` : ''}.`);
}

function cmdStats(flags) {
  let ts = load();
  if (flags.account) ts = ts.filter(t => t.account === flags.account.toLowerCase());
  if (flags.otc) ts = ts.filter(t => t.otc === flags.otc.toLowerCase());
  if (flags.rule) ts = ts.filter(t => (t.rule || 'untagged') === flags.rule);
  if (flags.pair) ts = ts.filter(t => t.pair === flags.pair.toUpperCase().replace(/\s*OTC$/, ''));
  if (flags.since) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(flags.since)) throw new Error('--since must be YYYY-MM-DD');
    ts = ts.filter(t => t.date >= flags.since);
  }
  const by = flags.by || 'account';
  const GROUPS = {
    account: t => t.account,
    rule: t => t.rule || 'untagged',
    trend: t => t.trend || 'unknown',
    stoch: t => t.stoch || 'unknown',
    rsi: t => t.rsi || 'unknown',
    pair: t => t.pair,
    direction: t => t.direction,
    payout: t => `${t.payout_pct}%`,
    otc: t => (t.otc === 'yes' ? 'OTC' : 'normal'),
    hour: t => `${t.time.slice(0, 2)}:00`,
  };
  const keyFn = GROUPS[by];
  if (!keyFn) throw new Error(`--by must be one of: ${Object.keys(GROUPS).join(', ')}`);
  if (!ts.length) { console.log('No trades match.'); return; }

  const groups = new Map();
  for (const t of ts) groups.set(keyFn(t), [...(groups.get(keyFn(t)) || []), t]);
  const row = (name, s) => [name, s.n, `${s.wins}-${s.losses}${s.draws ? `-${s.draws}` : ''}`, pct(s.wr),
    s.n ? `${pct(s.lo)} to ${pct(s.hi)}` : '-', pct(s.be), money(s.net)];
  const all = summarise(ts);
  const rows = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => row(k, summarise(g)));
  if (groups.size > 1) rows.push(row('ALL', all));

  printTable([by, 'trades', 'W-L', 'win %', '95% range', 'break-even', 'net'], rows, 'lrrrrrr');
  console.log('\n95% range: where your true win rate probably lies, given this many trades.');
  console.log(verdict(all));
  if (!flags.account && groups.size > 1 && by !== 'account') console.log('Tip: add --account demo or --account real so the two are not mixed.');
  const open = ts.filter(t => !t.result).length;
  if (open) console.log(`${open} trade(s) still open: node trades.mjs open`);
}

// ---------- Main ----------

const FLAG_NAMES = ['account', 'pair', 'otc', 'dir', 'stake', 'payout', 'expiry', 'rule', 'entry', 'reason',
  'result', 'date', 'time', 'by', 'since', 'last', 'candles', 'trend', 'stoch', 'rsi', 'hours', 'impact'];

try {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { ...Object.fromEntries(FLAG_NAMES.map(n => [n, { type: 'string' }])), help: { type: 'boolean', short: 'h' } },
  });
  const flags = Object.fromEntries(Object.entries(values).map(([k, v]) => [ALIASES[k] || k, v]));
  const [cmd, ...args] = positionals;

  if (!cmd || cmd === 'help' || values.help) console.log(USAGE);
  else if (cmd === 'add') await cmdAdd(flags);
  else if (cmd === 'result') cmdResult(args);
  else if (cmd === 'open') printTrades(load().filter(t => !t.result));
  else if (cmd === 'list') printTrades(load().slice(-(Number(flags.last) || 10)));
  else if (cmd === 'stats') cmdStats(flags);
  else if (cmd === 'rules') printRules();
  else if (cmd === 'news') await cmdNews(flags);
  else if (cmd === 'market') await cmdMarket(flags);
  else throw new Error(`Unknown command "${cmd}".\n\n${USAGE}`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
