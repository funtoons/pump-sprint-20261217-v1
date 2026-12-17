# Pump Sprint — selective momentum paper bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/funtoons/pump-sprint-20261217-v1/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/funtoons/pump-sprint-20261217-v1/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL). Paper money only; no real funds.

## Strategy

- Entry tiers on bonding curves holding 3–78 SOL of real reserves, at
  least 18 trades seen, no single large dump in the last 300 slots:
  (A) deep dip from the seen peak on a still-liquid curve once buy
  pressure returns, or clean accumulation with no sellers at all;
  (B) strong momentum (+50% over 300 slots), sized small;
  (C) liquid curves grinding up, tiny size for distinct-mint breadth.
- Sizes: A up to 0.20 SOL, B up to 0.05 SOL, C up to 0.025 SOL, all
  capped under the per-order reserve limit.
- Exit: hard take-profit, trailing stop, hard stop-loss, stagnation
  exit, and a maximum holding time.
- One round trip per mint, at most five open positions, no clock, no
  randomness, no network: the same batches always produce the same orders.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, zero dependencies).
- `vendor/makefun-bot.ts` — the kit's replay shim, copied unchanged.
