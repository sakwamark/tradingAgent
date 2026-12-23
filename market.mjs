// Market context for normal (non-OTC) pairs: economic news and trading sessions.
// News comes from the free weekly calendar feed that ForexFactory publishes.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CACHE_MAX_AGE_MS = 60 * 60 * 1000; // the feed is rate-limited: fetch at most once an hour
const IMPACT_RANK = { Low: 1, Medium: 2, Holiday: 2, High: 3 };

// Returns { events, stale }. Falls back to an old cache if the feed can't be reached.
export async function loadCalendar(cachePath, { timeoutMs = 8000 } = {}) {
  let cached = null;
  if (existsSync(cachePath)) {
    try { cached = JSON.parse(readFileSync(cachePath, 'utf8')); } catch { cached = null; }
    if (cached && Date.now() - cached.fetchedAt < CACHE_MAX_AGE_MS) return { events: cached.events, stale: false };
  }
  try {
    const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`news feed answered ${res.status}`);
    const events = await res.json();
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ fetchedAt: Date.now(), events }));
    return { events, stale: false };
  } catch (e) {
    if (cached) return { events: cached.events, stale: true };
    throw new Error(`Could not load the news calendar (${e.message}).`);
  }
}

export const pairCurrencies = pair => pair.toUpperCase().replace(/\s*OTC$/, '').split('/').filter(Boolean);

export function eventsFor(events, { currencies, from, to, minImpact = 'Medium' }) {
  return events
    .map(e => ({ ...e, at: new Date(e.date) }))
    .filter(e => (IMPACT_RANK[e.impact] || 0) >= IMPACT_RANK[minImpact])
    .filter(e => !currencies || currencies.includes(e.country) || e.country === 'All')
    .filter(e => e.at >= from && e.at <= to)
    .sort((a, b) => a.at - b.at);
}

export const formatWhen = d =>
  d.toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export function formatEvent(e) {
  const extra = [e.forecast && `forecast ${e.forecast}`, e.previous && `prev ${e.previous}`].filter(Boolean).join(', ');
  return `${formatWhen(e.at)}  ${e.country.padEnd(3)}  ${e.impact.padEnd(7)}  ${e.title}${extra ? `  (${extra})` : ''}`;
}

// ---------- Sessions ----------

// Local opening hours of the main forex sessions. Intl handles daylight saving.
const SESSIONS = [
  { name: 'Sydney', tz: 'Australia/Sydney', open: 7, close: 16, currencies: ['AUD', 'NZD'] },
  { name: 'Tokyo', tz: 'Asia/Tokyo', open: 9, close: 18, currencies: ['JPY', 'AUD', 'NZD', 'CNH'] },
  { name: 'London', tz: 'Europe/London', open: 8, close: 17, currencies: ['GBP', 'EUR', 'CHF'] },
  { name: 'New York', tz: 'America/New_York', open: 8, close: 17, currencies: ['USD', 'CAD'] },
];

function zoned(tz, d) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(d);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return { day: p.weekday, mins: Number(p.hour) * 60 + Number(p.minute) };
}

export function marketStatus(d = new Date()) {
  const ny = zoned('America/New_York', d);
  // Spot forex closes Friday 17:00 New York time and reopens Sunday 17:00.
  const weekendClosed = ny.day === 'Sat' || (ny.day === 'Fri' && ny.mins >= 17 * 60) || (ny.day === 'Sun' && ny.mins < 17 * 60);
  const open = weekendClosed ? [] : SESSIONS.filter(s => {
    const z = zoned(s.tz, d);
    return !['Sat', 'Sun'].includes(z.day) && z.mins >= s.open * 60 && z.mins < s.close * 60;
  });
  return { weekendClosed, open };
}

export function describeMarket(pair, d = new Date()) {
  const { weekendClosed, open } = marketStatus(d);
  if (weekendClosed) return ['Forex market: closed for the weekend. Normal pairs are unavailable; only OTC trades now.'];
  const lines = [`Sessions open: ${open.length ? open.map(s => s.name).join(', ') : 'none of the main ones (quiet hours)'}`];
  const names = open.map(s => s.name);
  if (names.includes('London') && names.includes('New York')) lines.push('London/New York overlap: usually the busiest, most liquid hours.');
  if (pair) {
    const cur = pairCurrencies(pair);
    const home = open.filter(s => s.currencies.some(c => cur.includes(c))).map(s => s.name);
    lines.push(home.length
      ? `${pair}: its home session is open (${home.join(', ')}).`
      : `${pair}: none of its home sessions is open, so moves may be thin and choppy.`);
  }
  return lines;
}
