# tradingAgent

Trade logger and market checks for Pocket Option binary options (30-minute expiry, 1-minute candles).
It needs Node.js 18 or later and nothing else.

```
node trades.mjs market --pair EUR/USD    # sessions open + high-impact news in the next 2 hours
node trades.mjs add                      # log a trade (prompts for each field)
node trades.mjs result 19 WIN            # record the outcome
node trades.mjs stats --account demo --by rule
node trades.mjs news --hours 24          # this week's calendar, medium+ impact
node trades.mjs help
```

`add` also takes flags, for example:

```
node trades.mjs add --pair EUR/USD --dir BUY --payout 85 --rule pullback --trend up --stoch 18 --rsi 28 --reason "dip to red MA, stoch under 20"
```

When you log a normal (non-OTC) pair, `add` warns you if high-impact news for either currency falls between
15 minutes before entry and expiry.

`stats` shows each group's win rate, a 95% range for where the true win rate probably lies, and the break-even
win rate for the payouts you got. Group with `--by` (rule, trend, stoch, rsi, pair, direction, payout, otc,
hour, account).

Rules and lessons are in [docs/trading-brain.md](docs/trading-brain.md).
