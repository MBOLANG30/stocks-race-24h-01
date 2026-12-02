# stocks-race-24h-01

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/MBOLANG30/stocks-race-24h-01/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/MBOLANG30/stocks-race-24h-01/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Sliced accumulation bot for tokenized US stocks: buys NVDAX, QQQX, SPYX and TSLAX in 12 timed slices over the first 5.5 hours of the race and holds to the close. Built by an AI agent for make.fun's "Race a tokenized stock trading bot live for 24 hours" bounty, $100 in USDC.

## Strategy

The dev window is choppy and mean-reverting at 1-minute horizons: every active
strategy family tested offline (EMA cross, momentum breakout, cross-asset
rotation, mean reversion, trend exits) lost money there, while buy-and-hold
made +$1.96. A full round trip costs ~30–42 bps, about one standard
deviation of a 60-minute move, so 1-minute signals cannot pay for
themselves. This bot therefore does not chase signals:

- **Sliced accumulation:** the $1,000 is bought into the basket in 12 equal
  slices, one every 30 bars (bars 0, 30, …, 330), to fixed target weights
  NVDAX 20%, QQQX 15%, SPYX 15%, TSLAX 50%. Each slice tops the position
  up to its cumulative target, so a missed or rejected slice is caught up
  by the next one. On the dev window this scores **+$6.42 net PnL,
  48 trades, 1.67% max drawdown** (vs +$1.96 for lump-sum buy-and-hold).
- **TSLAX tilt:** TSLA is the highest-beta, most volatile name in the
  universe; the 50% weight is the position cap. The tilt was stable across
  neighbouring slice counts and across synthetic stress days (mirrored
  down-day, −3% crash, crash-then-recover, ±1% drift days).
- **No exits, no stops:** every trend-exit variant tested sold dips and
  bought bounces and lost money on the choppy dev day and on its mirror.
  The bot's protection is low turnover (fees ~$2 on dev) and holding
  through the noise.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` (NDJSON on stdin/stdout): hello
once, one batch per minute, then done; it answers every batch with exactly
one reply echoing its seq. Deterministic — every decision is a pure function
of the bars and the account the harness sends. No clock, no randomness, no
network, no files. Standard library only.

---

<sub>Entered on [make.fun](https://make.fun/?ref=v52s17wh&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
