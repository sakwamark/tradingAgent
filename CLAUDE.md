# tradingAgent

A rule-based "trading brain" for Pocket Option Quick High/Low binary options. The user's standard trade is a
30-minute expiry on 1-minute candles with a $1 stake. On 23 Dec 2026 they switched from OTC pairs to normal (real-market) pairs.

- Rules and lessons: [docs/trading-brain.md](docs/trading-brain.md)
- Trade log: [data/trades.csv](data/trades.csv), managed with `trades.mjs` (see [README.md](README.md))
- Node is installed at `C:\Program Files\nodejs\node.exe` but may not be on PATH in Claude's shell: call it by full path.

## When the user sends a screenshot

Claude cannot see the user's screen or log in to Pocket Option. It works only from pasted screenshots. For each one:

1. **Read closed trades** from the Trades panel ("Closed" tab). Each row shows: pair and payout %, a direction arrow
   (green ↗ = BUY, red ↘ = SELL), the stake, the payout amount, the close time and the profit. A profit of +$0.9x
   means WIN, $0 means LOSS, and the stake returned means DRAW. The date header sits above its rows.
   The time shown is the **close** time, so the open time is 30 minutes earlier.
2. **Record results** for trades already in the log: `node trades.mjs open`, match on pair + direction + time,
   then `node trades.mjs result <id> WIN|LOSS|DRAW`.
3. **Add closed trades that are missing** from the log, using `add` with `--result`, `--date` and `--time` (open time).
4. **Log a trade still open on the chart.** It shows as a ▲$1/▼$1 marker with a countdown, or in the "Opened" tab.
   Read from the chart: the entry price, the trend (red MA slope plus highs/lows: up/down/sideways), the Stochastic
   value or zone and the RSI value or zone at entry, and the setup rule (`node trades.mjs rules`). Put
   "context read from the HH:MM screenshot" in `--reason`.
5. **Never guess** a result or a reading you can't see clearly. Leave the field blank or ask.
6. **Report back:** what was recorded, then `node trades.mjs stats --account demo --by rule` (and `--by stoch`,
   `--by trend` once those have data). Point out any pattern, always with the sample size. Under 50 trades proves nothing.
7. If the screenshot shows a chart with no trade, read it against the rules in docs/trading-brain.md. For a normal
   pair, run `node trades.mjs market --pair <PAIR>` first and mention any news or closed sessions.

## News and market links

- Calendar feed used by `market.mjs`: https://nfs.faireconomy.media/ff_calendar_thisweek.json
  (this week only, rate-limited, cached for 1 hour in data/.calendar-cache.json)
- For people: https://www.forexfactory.com/calendar and https://www.investing.com/economic-calendar/
- For events beyond this week, or the reason behind a big move, use web search.
