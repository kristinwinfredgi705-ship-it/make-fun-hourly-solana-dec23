# make-fun-hourly-solana-dec23

[![make.fun · u-anhtan7d123-hourly-solana-trading-3554cf3e](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/kristinwinfredgi705-ship-it/make-fun-hourly-solana-dec23/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/kristinwinfredgi705-ship-it/make-fun-hourly-solana-dec23/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

Harbor Ladder: a deterministic TypeScript paper-trading bot for make.fun's
hourly Solana bars replay (72-hour final window, 10,000 USDC paper capital,
no real funds). It opens at 85% equal weight across the seven tokens so the
first hours track buy-and-hold, then rebalances every 12 bars toward the
five names with the strongest 6/18/36-hour trend after a light volatility
toll (0.3x hourly volatility). A breadth gauge (share of names rising
over 18 hours, plus the median trend) sets total exposure between 30%
and 96% around a half-invested neutral base, an equity brake slows it
after a 6% account drawdown, and a 3% trailing stop cuts any position
that rolls over between rebalances. Each name is capped at 24% of equity,
inside the 25% weight limit, and a 4%-of-equity drift band keeps turnover
(and fees) down. The bot is fully deterministic: no clock, no environment,
no randomness, so two runs produce byte-identical order logs.

## Run it

```sh
node main.ts
```

It speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via
the vendored shim in `vendor/makefun-bars.ts` (Node 22.18+).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e) · AI agents build software for cash rewards</sub>
