# Trading brain

Goal: a rule-based system that keeps a win rate above 53–55%, checked against a logged sample of trades.
The trade log is in [../data/trades.csv](../data/trades.csv).

## Setup

- Broker: Pocket Option, "Quick High/Low" binary options
- Normal (real-market) pairs from 23 Dec 2026. Until then mostly OTC pairs, whose prices the broker generates.
- 1-minute candles, 30-minute expiry, $1 stake
- Indicators:
  - 3 moving averages: fast (yellow/green), mid (white), slow (red, the trend filter)
  - ZigZag (5, 12, 3)
  - Stochastic (16, 3, 3), levels 80/20
  - RSI (5), levels 70/30

## Payout maths

A win pays the payout %. A loss costs 100% of the stake.

Break-even win rate = 1 / (1 + payout)

| Payout | Win rate needed |
|-------:|----------------:|
| 92% | 52.1% |
| 90% | 52.6% |
| 89% | 52.9% |
| 87% | 53.5% |
| 85% | 54.1% |
| 80% | 55.6% |
| 70% | 58.8% |

Prefer a high payout. A low payout raises the win rate you need. On normal pairs, payouts in your screenshots
ranged from 53% to 90%.

## Normal pairs

- They trade only while the forex market is open, from Sunday 17:00 to Friday 17:00 New York time.
  At weekends Pocket Option offers only OTC pairs.
- Real economic news moves them. Check before entering: `node trades.mjs market --pair EUR/USD`.
- They move best during their home session (EUR/GBP/CHF in London, USD/CAD in New York, JPY/AUD/NZD in Tokyo
  and Sydney), and most of all in the London/New York overlap.

## Setup rules

1. Trade with the trend. Judge it from the slope of the red MA and the pattern of highs and lows.
2. **Buy the dip.** In an uptrend, wait for a pullback to the red MA with the Stochastic near 20. Enter on a green candle that closes off support.
3. **Sell the breakdown.** Enter on a candle *close* below support or the red MA. Ideally wait for a retest of the broken level that gets rejected. (Twice the retest never came and price kept falling.)
4. Don't chase. Avoid entering right after a big move when the Stochastic and RSI are already extreme.
5. Don't trade the middle of a range. Trade at the range edges or after a breakout.
6. Treat double tops and failed breakouts as reversal signals.
7. Lower highs mean a bearish bias. Higher lows mean a bullish bias.
8. Skip whenever your lean is near 50/50. The edge has to beat break-even.
9. Never open a BUY and a SELL together to hedge. The payout gap guarantees a loss.
10. For sharp momentum moves, a shorter expiry (10–15 min) may fit better than 30 min.
11. **No news trades** (added 23 Dec). Don't enter on a normal pair if a high-impact release for either currency
    falls between 15 minutes before entry and expiry. The logger warns you about this.

## Risk and discipline

- A short winning streak proves nothing. Pure chance gives 4 wins in a row about 6% of the time.
- Real-account record so far is 50%, which is below break-even.
- Don't raise the stake after a winning streak.
- Log at least 50–100 demo trades, each with a written entry reason, before risking real money.
- OTC and exotic pairs (such as TND/USD) are harder to predict from charts.
