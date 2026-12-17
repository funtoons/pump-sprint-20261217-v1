# Pump Sprint — selective momentum paper bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/funtoons/pump-sprint-20261217-v1/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/funtoons/pump-sprint-20261217-v1/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL). Paper money only; no real funds.

## Strategy

- Entry: bonding curves holding 3–78 SOL of real reserves, at least 18
  trades seen, price up over a 300-slot window and still rising over a
  70-slot window, with broad recent buy pressure (distinct buyers, buy SOL
  ahead of sell SOL) and no single large dump in the window.
- Two size tiers: strong signals buy up to 0.35 SOL, weaker breadth signals
  up to 0.06 SOL; both capped under the per-order reserve limit.
- Exit: hard take-profit, trailing stop armed after a solid gain, hard
  stop-loss, stagnation exit, and a maximum holding time.
- One round trip per mint, at most five open positions, no clock, no
  randomness, no network: the same batches always produce the same orders.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, zero dependencies).
- `vendor/makefun-bot.ts` — the kit's replay shim, copied unchanged.
