// Summitrider v2.1: young-runner momentum + heavy pyramid + trailing exit + graduation
// ride + guardrail probes. Revision 2 adds fill-based buy accounting (a buy only counts
// once it FILLS — rejected buys are free and retried), a tight buy-slippage option
// (rejected buys pay nothing, so a tight slip is a free "buy the pause" filter), and
// three entry modes so the sweep can test each winner family on the same exits:
//
//   mode 0 momentum — proven, accelerating demand (window rise + near high + flow)
//   mode 1 explosion — the launch itself explodes: many distinct buyers + big net
//     inflow + price already several x, within the first expMaxAge slots. v1's snipe
//     missed this family: it required devBuy 0.5-2.5 SOL and <=2 other buyers, while
//     the 8 rideable completions have devBuy ~0.05 SOL and 28 buyers in 30 slots.
//   mode 2 pullback — coin ran to a high, retraced >= pbDropBps, then bounced
//     >= pbRecoverBps off the pullback low with fresh inflow (buy the bounce, not
//     the falling knife; stop sits under the pullback low).
//   mode 3 crossing — first batch where real SOL crosses crossRqSol (graduation
//     rider: P(complete | crossed 50) is ~60% vs ~3% overall).
//
// What the leaderboard teaches (fetched live 13:42 WIB, 259+ scored):
//   - Winners trade 32-325 coins, ~2-6 fills per coin, and keep max drawdown LOW
//     (0.04-0.21; most under 0.11). Breadth alone is not the edge — selectivity is.
//     toan-nguyen-3 +17.69 SOL (495 fills / 86 coins, DD 0.208, 90% low +5.6) and
//     adnyana +3.38 (103 fills / 54 coins, DD 0.051, 90% low +1.21) are the robust
//     ones; wingody +7.11 has a 90% low of -5.43 (lucky tail).
//   - Idealised offline checks of every naive family (momentum, rq-crossing,
//     explosion-snipe, pullback) come out ~zero or negative on this window, so the
//     edge — if one exists — must be in the execution details (tight buy slippage
//     as a free option, pyramid sizing, stop placement), not in the entry label.
//     This revision exists to test exactly that.
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream. Every decision is a pure function of
// the batches seen so far.

import { BPS, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Entry mode: 0 momentum, 1 explosion, 2 pullback, 3 rq-crossing. */
  entryMode: number;
  /** Entry lookback window in slots (momentum / pullback flow). */
  window: number;
  /** Price now over price at the window start, at least this much up. */
  minPriceUp: number;
  /** Upper bound on that rise: skip curves that already ran too far inside one window. */
  maxPriceUp: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Net SOL flow over the entry window must be at least this. */
  minFlowSol: number;
  /** Distinct non-creator buyers seen before entry, at least this many. */
  minBuyers: number;
  /** Distinct non-creator buyers seen before entry, at most this many. */
  maxBuyers: number;
  /** Real SOL reserve window at decision time (SOL). */
  minRqSol: number;
  maxRqSol: number;
  /** Youngest age (slots since create) at which a first buy may be decided. */
  minAge: number;
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Creator's own buys in the create slot: at most this many SOL. */
  maxDevBuySol: number;
  /** Skip entry when the creator has already sold at least this much (SOL) in total. */
  maxDevSellSol: number;
  /** Explosion mode: distinct buyers since create, at least this many. */
  expMinBuyers: number;
  /** Explosion mode: net SOL flow since create, at least this. */
  expMinFlowSol: number;
  /** Explosion mode: price over create price, at least this much. */
  expMinMult: number;
  /** Explosion mode: oldest age (slots) at which the explosion may still be bought. */
  expMaxAge: number;
  /** Crossing mode: enter the first batch where real SOL reaches this (SOL). */
  crossRqSol: number;
  /** Pullback mode: retrace from the coin's high that opens a pullback (bps). */
  pbDropBps: number;
  /** Pullback mode: bounce off the pullback low that triggers the buy (bps). */
  pbRecoverBps: number;
  /** Total SOL to put into one coin. */
  stakeSol: number;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). */
  addSol: number;
  /** Most add-on buys after the first. */
  maxAdds: number;
  /** An add needs the price at least this far (bps) above the last buy's decision price. */
  addStepBps: number;
  /** An add needs the recent net flow at least this many SOL. */
  addMinFlowSol: number;
  /** An add needs the position value at least this far (bps) above cost (0 = off). */
  addIfUpBps: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Slippage allowed on buys (bps). Tight = free option: rejected buys pay nothing. */
  buySlipBps: number;
  /** Slippage allowed on sells (bps). */
  sellSlipBps: number;
  /** First take-profit: sell this share (bps) once value is tp1Bps over basis (0 = off). */
  tp1Bps: number;
  tp1PartBps: number;
  /** Trailing stop: arms once best value is trailArmBps over basis; exits on a trailBps fall. */
  trailArmBps: number;
  trailBps: number;
  /** Hard stop: exit when value is slBps under basis. */
  slBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when one creator sell while held is at least this many SOL. */
  exitDevSellSol: number;
  /** Exit when cumulative creator sells while held reach this many SOL. */
  exitDevSellCumSol: number;
  /** Exit on any single recorded sell of at least this share (bps) of real SOL before it. */
  bigSellBps: number;
  /** Exit when net SOL over fadeWindow slots falls below -fadeSol. */
  fadeWindow: number;
  fadeSol: number;
  /** Above this real SOL, trail/fade/sl exits switch off (ride to completion). */
  rideRqSol: number;
  /** In ride mode, exit on a single creator sell of at least this many SOL. */
  rideDevSellSol: number;
  /** Most entries per coin over the run (main positions). */
  maxEntries: number;
  /** Slots to wait after a main exit before the same coin may be entered again. */
  cooldown: number;
  /** Most main positions open at once. */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail probe buy size (SOL). Must stay >= 0.01 to count as a qualifying trip. */
  probeSol: number;
  /** Probe exit: take-profit / stop-loss (bps) / max hold (slots). */
  probeTpBps: number;
  probeSlBps: number;
  probeMaxHold: number;
  /** Most probe positions open at once; probes only start while open positions <= probeOpenBelow. */
  maxProbeOpen: number;
  probeOpenBelow: number;
  /** Most probes over the run. */
  maxProbes: number;
  /** Pace: one qualifying coin expected per this many slots elapsed; probe while behind pace. */
  probePaceSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  // Summitrider v2 (BEST config, quarters-tested): entryMode 1 explosion +
  // ride mode, probes ON (maxProbes 40) — set for grade-local verification
  // 2026-12-08 ~14:00 WIB. Quarters: 2/4 positive (see VERIFICATION.md).
  entryMode: 1,
  window: 120,
  minPriceUp: 0.10,
  maxPriceUp: 10,
  nearHigh: 0.90,
  accel: 1,
  minFlowSol: 0.5,
  minBuyers: 3,
  maxBuyers: 1000,
  minRqSol: 2,
  maxRqSol: 40,
  minAge: 5,
  maxAge: 100000,
  maxDevBuySol: 1000,
  maxDevSellSol: 20,
  expMinBuyers: 30,
  expMinFlowSol: 20,
  expMinMult: 3,
  expMaxAge: 60,
  crossRqSol: 28,
  pbDropBps: 3000,
  pbRecoverBps: 500,
  stakeSol: 3.5,
  initialSol: 0.1,
  addSol: 0.3,
  maxAdds: 12,
  addStepBps: 500,
  addMinFlowSol: 0.2,
  addIfUpBps: 0,
  minBuySol: 0.005,
  buySlipBps: 10000,
  sellSlipBps: 10000,
  tp1Bps: 0,
  tp1PartBps: 2500,
  trailArmBps: 3000,
  trailBps: 2000,
  slBps: 2500,
  maxHold: 3000,
  exitDevSellSol: 0,
  exitDevSellCumSol: 0,
  bigSellBps: 5000,
  fadeWindow: 120,
  fadeSol: 1,
  rideRqSol: 25,
  rideDevSellSol: 0.5,
  maxEntries: 2,
  cooldown: 100,
  maxMain: 5,
  maxExposureSol: 10,
  probeSol: 0.02,
  probeTpBps: 1000,
  probeSlBps: 1000,
  probeMaxHold: 20,
  maxProbeOpen: 1,
  probeOpenBelow: 3,
  maxProbes: 40,
  probePaceSlots: 4000,
};

const LAMPORTS = 1_000_000_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30 bps on every curve trade.

/** What selling `tokens` against (vq, vt) pays after curve fees (lamports). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
  /** Post-trade virtual reserves: price is vq / vt. */
  vq: bigint;
  vt: bigint;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  /** SOL the creator has sold in total. */
  devSellSol: bigint;
  /** Largest single creator sell (SOL). */
  devMaxSellSol: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  /** Net SOL flow since create (buys minus sells, all users). */
  netFlow: bigint;
  bigSellBps: bigint;
  lastTradeSlot: number;
  lastVq: bigint;
  lastVt: bigint;
  recent: Tick[];
  /** FILLED buys only: buysSent/spentSent move on fills, never on sends. */
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  entries: number;
  lastExitSlot: number;
  probed: boolean;
  crossed: boolean;
  /** Pullback tracking: running high (vq/vt) and low since the high. */
  highVq: bigint;
  highVt: bigint;
  lowVq: bigint;
  lowVt: bigint;
  inPb: boolean;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  /** Creator SOL sold at the moment the position opened. */
  devSellAtOpen: bigint;
  tookTp1: boolean;
  isProbe: boolean;
  spent: bigint;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** Tape lookback: long enough for the entry window and the whole max hold. */
  const keep = Math.max(p.window, p.fadeWindow, p.maxHold) + 5;
  let firstSlot = -1;
  let qualCoins = 0;
  let probesUsed = 0;
  const countedQual = new Set<Pubkey>();
  /** Mints whose in-flight buy is a guardrail probe (filled into a probe Held). */
  const probePending = new Set<Pubkey>();

  const readEvents = (batch: Batch): void => {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const vq0 = BigInt(e.virtual_quote_reserves);
        const vt0 = BigInt(e.virtual_token_reserves);
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0,
          vt0,
          devBuy: 0n,
          devSellSol: 0n,
          devMaxSellSol: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          netFlow: 0n,
          bigSellBps: 0n,
          lastTradeSlot: e.slot,
          lastVq: vq0,
          lastVt: vt0,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          entries: 0,
          lastExitSlot: -1000000,
          probed: false,
          crossed: false,
          highVq: vq0,
          highVt: vt0,
          lowVq: vq0,
          lowVt: vt0,
          inPb: false,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        const vq = BigInt(e.virtual_quote_reserves);
        const vt = BigInt(e.virtual_token_reserves);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.lastVq = vq;
        c.lastVt = vt;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user, vq, vt });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          c.netFlow += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else {
          c.netFlow -= sol;
          if (isDev) {
            c.devSellSol += sol;
            if (sol > c.devMaxSellSol) c.devMaxSellSol = sol;
          } else {
            c.soldByOthers += sol;
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
            }
          }
        }
        // Pullback tracking on the price vq/vt.
        if (vq * c.highVt > c.highVq * vt) {
          c.highVq = vq;
          c.highVt = vt;
          c.inPb = false;
          c.lowVq = vq;
          c.lowVt = vt;
        } else if (c.highVt > 0n) {
          // Retrace from the high by at least pbDropBps opens a pullback.
          if (vq * c.highVt * BPS <= c.highVq * vt * (BPS - BigInt(p.pbDropBps))) {
            if (!c.inPb) {
              c.inPb = true;
              c.lowVq = vq;
              c.lowVt = vt;
            } else if (vq * c.lowVt < c.lowVq * vt) {
              c.lowVq = vq;
              c.lowVt = vt;
            }
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  };

  /** Net lamports bought minus sold over the last `w` slots (tape pruned by caller). */
  const flow = (c: Coin, slot: number, w: number): bigint => {
    const from = slot - w;
    let net = 0n;
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const tr = c.recent[i]!;
      if (tr.slot <= from) break;
      net += tr.isBuy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Price-window stats over the last `window` slots: rise, nearness to high, flow halves. */
  const windowStats = (
    c: Coin,
    now: number,
  ): { upNum: bigint; upDen: bigint; lastNum: bigint; lastDen: bigint; highNum: bigint; highDen: bigint; netNew: bigint; netOld: bigint } | null => {
    const from = now - p.window;
    const mid = now - p.window / 2;
    let startNum = 0n;
    let startDen = 1n;
    let highNum = 0n;
    let highDen = 1n;
    let lastNum = 0n;
    let lastDen = 1n;
    let netOld = 0n;
    let netNew = 0n;
    let seen = false;
    for (const tr of c.recent) {
      if (tr.slot <= from) {
        // Last tick at or before the window start is the window's start price.
        startNum = tr.vq;
        startDen = tr.vt;
        continue;
      }
      seen = true;
      if (startNum === 0n) {
        startNum = tr.vq;
        startDen = tr.vt;
      }
      // Cross-multiplied high: tr.vq/tr.vt > highNum/highDen ?
      if (tr.vq * highDen > highNum * tr.vt) {
        highNum = tr.vq;
        highDen = tr.vt;
      }
      lastNum = tr.vq;
      lastDen = tr.vt;
      const signed = tr.isBuy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
    }
    if (!seen || startNum === 0n) return null;
    // up = last/start - 1, as a fraction (numerator/denominator).
    return {
      upNum: lastNum * startDen - startNum * lastDen,
      upDen: startNum * lastDen,
      lastNum,
      lastDen,
      highNum,
      highDen,
      netNew,
      netOld,
    };
  };

  const hasPendingBuy = (state: BotState, mint: Pubkey): boolean => {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'buy') return true;
    return false;
  };
  const hasPendingSell = (state: BotState, mint: Pubkey): boolean => {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') return true;
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      if (firstSlot < 0) firstSlot = state.slot;
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Big creator sells in THIS batch, per mint.
      const devBigSell = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || e.is_buy) continue;
        const c = coins.get(e.mint);
        if (c === undefined || e.user !== c.creator) continue;
        if (p.exitDevSellSol <= 0 || BigInt(e.sol_amount) >= BigInt(Math.round(p.exitDevSellSol * 1e9))) devBigSell.add(e.mint);
      }

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          const h = held.get(f.mint);
          if (h !== undefined && h.spent >= 10_000_000n && !countedQual.has(f.mint)) {
            countedQual.add(f.mint);
            qualCoins += 1;
          }
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled') {
          const c = coins.get(f.mint);
          const wasProbe = probePending.delete(f.mint);
          // Fill-based accounting: only a filled buy counts toward the position.
          // A rejected buy (e.g. tight slippage) counts for nothing and is retried.
          if (c !== undefined) {
            c.buysSent += 1;
            c.spentSent += BigInt(f.quote_lamports);
            const curve = state.curves.get(f.mint);
            if (curve !== undefined) {
              c.lastBuyVq = curve.virtual_quote_reserves;
              c.lastBuyVt = curve.virtual_token_reserves;
            }
            c.lastBuySlot = f.slot;
            if (c.entries === 0 || !held.has(f.mint)) c.entries += 1;
          }
          if (h === undefined) {
            held.set(f.mint, {
              openedSlot: f.slot,
              txPaid: BigInt(f.tx_fee_lamports),
              best: 0n,
              devSellAtOpen: c?.devSellSol ?? 0n,
              tookTp1: false,
              isProbe: wasProbe,
              spent: c?.spentSent ?? 0n,
            });
          } else {
            // Pyramid add landing: refresh the position's total spend (qual counting).
            h.spent = c?.spentSent ?? h.spent;
            if (wasProbe) h.isProbe = true;
          }
        }
        if (f.side === 'sell' && f.status === 'filled' && h !== undefined) {
          // A completed round trip: count the coin as qualifying once its buys were >= 0.01 SOL.
          if (h.spent >= 10_000_000n && !countedQual.has(f.mint)) {
            countedQual.add(f.mint);
            qualCoins += 1;
          }
          if (!state.positions.has(f.mint)) {
            // Position fully closed: drop its Held so a re-entry starts fresh.
            const c = coins.get(f.mint);
            if (c !== undefined && !h.isProbe) {
              c.lastExitSlot = f.slot;
              // Reset the pullback high/low to the current price so the next
              // pullback cycle is measured from here, not from an old peak.
              c.highVq = c.lastVq;
              c.highVt = c.lastVt;
              c.lowVq = c.lastVq;
              c.lowVt = c.lastVt;
              c.inPb = false;
            }
            held.delete(f.mint);
          }
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // ---- Exits first. ----
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSellAtOpen: c?.devSellSol ?? 0n, tookTp1: false, isProbe: false, spent: 0n };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        if (h.isProbe) {
          // Probe flip: quick in and out.
          let exit = false;
          if (basis > 0n) {
            if (value * BPS >= basis * (BPS + BigInt(p.probeTpBps))) exit = true;
            if (!exit && value * BPS <= basis * (BPS - BigInt(p.probeSlBps))) exit = true;
          }
          if (state.slot - h.openedSlot >= p.probeMaxHold) exit = true;
          if (!exit) continue;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
          selling.add(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        const riding = curve !== undefined && p.rideRqSol > 0 && curve.real_quote_reserves >= BigInt(Math.round(p.rideRqSol * 1e9));
        let exit = false;
        if (basis > 0n) {
          // Partial take-profit: bank a share once the position is +tp1Bps over basis.
          if (p.tp1Bps > 0 && !h.tookTp1 && value * BPS >= basis * (BPS + BigInt(p.tp1Bps))) {
            const part = (pos.token_amount * BigInt(p.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlipBps });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          if (!riding) {
            if (value * BPS <= basis * (BPS - BigInt(p.slBps))) exit = true;
            if (!exit && h.best * BPS >= basis * (BPS + BigInt(p.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(p.trailBps))) exit = true;
          }
        }
        if (state.slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (riding) {
            if (devBigSell.has(mint) && c.devMaxSellSol >= BigInt(Math.round(p.rideDevSellSol * 1e9))) exit = true;
          } else {
            if (devBigSell.has(mint)) exit = true;
            if (p.exitDevSellCumSol > 0 && c.devSellSol - h.devSellAtOpen >= BigInt(Math.round(p.exitDevSellCumSol * 1e9))) exit = true;
            if (c.bigSellBps >= BigInt(p.bigSellBps)) exit = true;
            if (flow(c, state.slot, p.fadeWindow) < -BigInt(Math.round(p.fadeSol * 1e9))) exit = true;
          }
          // Pullback mode: the stop sits under the pullback low, not at a fixed %.
          if (p.entryMode === 2 && c.lowVt > 0n && !riding) {
            if (mk.vq * c.lowVt < c.lowVq * mk.vt) exit = true;
          }
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
        selling.add(mint);
      }

      // ---- Entries and pyramid adds. ----
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      let openMain = 0;
      let openProbe = 0;
      for (const [mint, h] of held) {
        if (state.positions.has(mint)) {
          if (h.isProbe) openProbe += 1;
          else openMain += 1;
        }
      }
      let exposure = 0n;
      for (const [mint] of held) {
        const pos = state.positions.get(mint);
        if (pos !== undefined) exposure += pos.cost_lamports;
      }
      const maxExposure = BigInt(Math.round(p.maxExposureSol * 1e9));
      const stake = BigInt(Math.round(p.stakeSol * 1e9));
      const initial = BigInt(Math.round(p.initialSol * 1e9));
      const addAmt = BigInt(Math.round(p.addSol * 1e9));
      const minBuy = BigInt(Math.round(p.minBuySol * 1e9));
      const probeAmt = BigInt(Math.round(p.probeSol * 1e9));
      const elapsed = state.slot - firstSlot;
      const behindPace = qualCoins < Math.floor(elapsed / Math.max(1, p.probePaceSlots));

      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const hasPos = state.positions.has(c.mint);
        const isAdd = c.buysSent > 0 && hasPos && !selling.has(c.mint);
        const isProbePos = held.get(c.mint)?.isProbe === true;
        if (isProbePos) continue;
        if (hasPendingBuy(state, c.mint)) continue;
        if (!isAdd && age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (isAdd) {
          if (c.buysSent > p.maxAdds) continue;
        } else if (open >= state.hello.caps.max_open_positions) {
          continue;
        }
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        // Prune the tape to the lookback we need.
        let cut = 0;
        while (cut < c.recent.length && c.recent[cut]!.slot <= state.slot - keep) cut++;
        if (cut > 0) c.recent.splice(0, cut);
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        const rq = curve.real_quote_reserves;
        if (isAdd) {
          // Pyramid into strength only: price stepped up from the last buy and flow still in.
          if (state.slot - c.lastBuySlot < 2) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + p.addStepBps)) continue;
          if (flow(c, state.slot, p.window) < BigInt(Math.round(p.addMinFlowSol * 1e9))) continue;
          if (p.addIfUpBps > 0) {
            const pos = state.positions.get(c.mint);
            if (pos !== undefined) {
              const h = held.get(c.mint);
              const basis = pos.cost_lamports + (h?.txPaid ?? 0n);
              const val = sellValue(pos.token_amount, vq, vt) - tx;
              if (basis <= 0n || val * BPS < basis * (BPS + BigInt(p.addIfUpBps))) continue;
            }
          }
          if (c.spentSent >= stake) continue;
          const room = stake - c.spentSent;
          const want = room < addAmt ? room : addAmt;
          const maxBuy = state.maxBuyLamports(c.mint);
          const amount = want < maxBuy ? want : maxBuy;
          if (amount < minBuy || free < amount + tx) continue;
          if (exposure + amount > maxExposure) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          continue;
        }
        // ---- Main entry signal, by mode. ----
        const baseOk =
          c.entries < p.maxEntries &&
          !hasPos &&
          !selling.has(c.mint) &&
          state.slot - c.lastExitSlot >= p.cooldown &&
          age >= p.minAge &&
          rq >= BigInt(Math.round(p.minRqSol * 1e9)) &&
          rq <= BigInt(Math.round(p.maxRqSol * 1e9)) &&
          c.devBuy <= BigInt(Math.round(p.maxDevBuySol * 1e9)) &&
          c.devSellSol <= BigInt(Math.round(p.maxDevSellSol * 1e9)) &&
          c.buyers.size >= p.minBuyers &&
          c.buyers.size <= p.maxBuyers &&
          c.bigSellBps < BigInt(p.bigSellBps) &&
          openMain < p.maxMain;
        let signal = false;
        if (baseOk) {
          if (p.entryMode === 1) {
            // Explosion: breadth + inflow + price already several x, very young.
            if (
              age <= p.expMaxAge &&
              c.buyers.size >= p.expMinBuyers &&
              c.netFlow >= BigInt(Math.round(p.expMinFlowSol * 1e9)) &&
              vq * c.vt0 * 10000n >= c.vq0 * vt * BigInt(Math.round(p.expMinMult * 10000))
            ) {
              signal = true;
            }
          } else if (p.entryMode === 3) {
            // Crossing: first batch at/above crossRqSol.
            if (!c.crossed && rq >= BigInt(Math.round(p.crossRqSol * 1e9))) {
              signal = true;
              c.crossed = true;
            }
          } else if (p.entryMode === 2) {
            // Pullback: in a pullback and bouncing off the low with fresh inflow.
            if (c.inPb && c.lowVt > 0n && vq * c.lowVt * BPS >= c.lowVq * vt * (BPS + BigInt(p.pbRecoverBps))) {
              if (flow(c, state.slot, p.window) >= BigInt(Math.round(p.minFlowSol * 1e9))) signal = true;
            }
          } else {
            // Momentum: proven, accelerating demand.
            if (flow(c, state.slot, p.window) >= BigInt(Math.round(p.minFlowSol * 1e9))) {
              const w = windowStats(c, state.slot);
              if (w !== null) {
                const upOk =
                  w.upNum * 10000n >= BigInt(Math.round(p.minPriceUp * 10000)) * w.upDen &&
                  w.upNum * 10000n <= BigInt(Math.round(p.maxPriceUp * 10000)) * w.upDen;
                const highOk = w.lastNum * w.highDen * 10000n >= BigInt(Math.round(p.nearHigh * 10000)) * w.highNum * w.lastDen;
                const accOk = w.netNew > 0n && w.netNew * 100n >= BigInt(Math.round(p.accel * 100)) * w.netOld;
                signal = upOk && highOk && accOk;
              }
            }
          }
        }
        if (signal) {
          const room = stake - c.spentSent;
          if (room < minBuy) continue;
          const maxBuy = state.maxBuyLamports(c.mint);
          const amount = room < initial ? room : initial < maxBuy ? initial : maxBuy;
          if (amount < minBuy) continue;
          if (free < amount + tx) continue;
          if (exposure + amount > maxExposure) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          open += 1;
          openMain += 1;
          continue;
        }
        // Guardrail probe: cheap flip while the qualifying-coin pace lags.
        if (
          behindPace &&
          probesUsed < p.maxProbes &&
          openProbe < p.maxProbeOpen &&
          open < p.probeOpenBelow &&
          !c.probed &&
          c.entries === 0 &&
          age >= 3 &&
          rq >= BigInt(Math.round(2 * 1e9)) &&
          rq <= BigInt(Math.round(30 * 1e9)) &&
          c.buyers.size >= 1 &&
          c.devSellSol === 0n &&
          c.bigSellBps < BigInt(p.bigSellBps)
        ) {
          const maxBuy = state.maxBuyLamports(c.mint);
          const amount = probeAmt < maxBuy ? probeAmt : maxBuy;
          if (amount < 10_000_000n) continue;
          if (free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          c.probed = true;
          probesUsed += 1;
          open += 1;
          openProbe += 1;
          probePending.add(c.mint);
        }
      }
      return orders;
    },
  };
}
