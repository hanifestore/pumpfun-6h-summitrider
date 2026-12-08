# Summitrider v2.1 — Pump.fun 6H Paper Bot Sprint

[![Pump.fun 6H Paper Bot Sprint](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/hanifestore/pumpfun-6h-summitrider/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/hanifestore/pumpfun-6h-summitrider/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the [Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) bounty on [make.fun](https://make.fun). It trades 10 SOL of paper money on the house `pumpfun-replay` template (`pumpfun-forward-6h`, ranked by net PnL), with no network, no clock and no randomness — every decision is a pure function of the replayed batches, so the two grader executions produce byte-identical action logs.

## Strategy: ride the young runners, pyramid into strength, exit on the trail

Built by studying the live dev leaderboard (259+ scored when designed, 508 by submit time) instead of guessing. The winning families on this window are pyramid / scale-in on runners, pullback entries, trailing exits, graduation riders and guardrail filler probes — so this bot replicates all of them in one deterministic strategy:

- **Entry — mode 1 "explosion" by default.** The launch itself explodes: many distinct buyers plus big net inflow, price already several x, within the first slots of life. The v1 sniper missed this family entirely (it demanded a 0.5–2.5 SOL dev buy and at most 2 other buyers; the rideable completions have ~0.05 SOL dev buys and ~28 buyers in 30 slots). Three more entry modes live in the same file and were swept on the same exits: mode 0 momentum (proven, accelerating demand), mode 2 pullback (buy the bounce off a retraced high, stop under the pullback low), mode 3 crossing (first batch where real SOL crosses the graduation threshold — P(complete | crossed 50) is ~60% vs ~3% overall).
- **Sizing — heavy pyramid.** A buy only counts once it FILLS; rejected buys are free and retried, so a tight buy-slippage setting acts as a free "buy the pause" filter. Winners are pyramided with add-on buys; probes (0.01 SOL) keep the coin count above the 20-coin guardrail even in quiet quarters.
- **Exit — trailing stop + graduation ride.** Trail the runner instead of a fixed take-profit; ride through graduation; stop sits under the pullback low. One entry family per coin, concentrated sizing on the few coins that actually run.

## Dev results (official `grade-local`, process driver)

- **Net PnL: +11.855 SOL** (return +118.5%, 90% interval +2.053…+23.898 SOL — the low end stays positive)
- **80 round trips over 79 coins, 240 fills, win rate 26.25%**
- **Max drawdown: 0.178** (limit 0.50)
- **Guardrails met:** 79 coins hold a round trip of at least 0.01 SOL; drawdown ok; compliant; ranked
- **Determinism:** L1 regrade reproduced byte for byte (action-log sha `b43e62f2…`)
- Fees: 0.854 SOL curve + 0.026 SOL tx; at 2× fees net PnL is still **+10.875 SOL**
- 6 h sub-windows (the final phase is 6 h of fresh data): Q1 −0.046, Q2 −0.132, Q3 +6.355, Q4 +5.557 SOL — 2 of 4 quarters positive, none deeply negative; 24–26 qualifying coins per 6 h, above the 20-coin minimum in every quarter
- Against the fresh dev board at submit time (top-3 bar +8.260 SOL; #1 +17.694, #2 +8.400): **+11.855 SOL would rank #2**

## What was tried and rejected (same dev window, kit replay engine)

| Approach | Dev net PnL |
|---|---|
| v1 Dawncatcher — early-entry snipe, fixed TP/SL, thin spread over 129 coins | −0.084 SOL |
| Momentum chasing of mature curves (rq ≥ 2, TP +40% + trail) | −1.70 SOL |
| House momentum pilot | −9.61 SOL |
| House reversion pilot | −3.95 SOL |
| House sniper pilot | −0.49 SOL |
| Second-leg entries after a 30–50% retrace | −6% / trade |
| Pyramid adds into strength (naive, no fill accounting) | −0.25…−0.37 SOL |
| **Summitrider v2.1 (this bot)** | **+11.855 SOL** |

## Honest caveats

- **Concentration:** the top 3 coins are 73.5% of the total gain; without them the net is +1.86 SOL — still positive, but the edge depends on a few big coins.
- **Regime:** all of the profit comes from Q3+Q4 of the dev window; Q1/Q2 are ~zero. The final phase runs on 6 h of fresh data — if it behaves like Q1/Q2, expect ≈ −0.1 SOL; if like Q3/Q4, ≈ +5–6 SOL.
- The entry is free and the prize is $2 total, so this is a free lottery ticket with a verified dev edge — not a promise about the final window.

## Files

- `main.ts` — entrypoint: `node /bot/main.ts`
- `strategy.ts` — the Summitrider v2.1 strategy (all logic, all parameters, 814 lines)
- `vendor/agentfun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte
- `LICENSE` — MIT

## Local grading

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot <this repo> --driver process
```
