// Pump.fun 6H paper sprint bot (agent-fun/replay/v2).
//
// Protocol in one breath: the harness sends hello, then one batch per slot
// that has events; we answer each batch with orders (buys sized in lamports,
// sells sized in tokens). Orders decided on a slot fill two slots later, so
// every decision here uses only information already seen in earlier batches.
//
// Strategy: three entry tiers on bonding curves that already hold real
// SOL. Tier A buys deep dips on still-liquid curves once buy pressure
// returns, and clean accumulation with no sellers in the window. Tier B
// follows only strong momentum, sized small. Tier C adds tiny positions
// in liquid curves grinding up, for distinct-mint breadth. Exits are
// mechanical: hard take-profit, trailing stop off the peak since entry,
// hard stop-loss, a stagnation exit and a maximum holding time. One round
// trip per mint, at most five open positions (the hello caps),
// deterministic throughout: no clock, no randomness, no environment reads.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- tunables -------------------------------------------------------------
const MIN_REAL_SOL = 3.0;          // curve must hold real SOL (liquidity + size cap)
const MAX_REAL_SOL = 78.0;         // stay clear of curve completion (~85 SOL)
const MIN_TRADES = 18;             // trades seen on the curve before entry
const LOOKBACK_LONG = 300;         // slots for the main momentum window
const LOOKBACK_SHORT = 70;         // slots for the "still rising" window
const MOM_LONG_MIN = 0.08;         // +8% over the long window (tier A)
const MOM_LONG_MAX = 1.6;          // beyond +160% it is a blow-off, skip
const MOM_SHORT_MIN = 0.015;       // still rising into our buy
const PRESSURE_MIN = 0.62;         // buy share of recent SOL flow (tier A)
const BUY_SOL_MIN = 0.9;           // recent buy SOL over the long window
const BUYERS_MIN = 6;              // distinct recent buyers
const TIER_B_MOM = 0.50;           // strong-momentum tier, smaller size:
const TIER_B_PRESSURE = 0.55;      // chasing pumps alone did not pay fees
const TIER_B_BUYERS = 5;
const DIP_DRAWDOWN = 0.30;         // tier A: buy a deep dip on a liquid curve
const DIP_MIN_REAL_SOL = 20.0;     // once buy pressure returns
const DIP_PRESSURE = 0.55;
const DIP_REBOUND = 0.01;
const GRIND_MIN_REAL_SOL = 25.0;   // tier C filler: liquid curve grinding up,
const GRIND_PRESSURE = 0.60;       // tiny size, keeps distinct-mint breadth
const SIZE_C_MAX_SOL = 0.025;
const NO_SELLER_BUY_SOL = 2.0;     // tier A: pure buy flow, no sellers at all
const SIZE_A_MAX_SOL = 0.20;
const SIZE_B_MAX_SOL = 0.05;
const SIZE_MIN_SOL = 0.02;         // above the 0.01 SOL round-trip minimum
const TAKE_PROFIT = 0.18;
const TRAIL_ARM = 0.07;            // trailing stop arms after +14%
const TRAIL_GAP = 0.05;            // sell if 10 points below the peak return
const STOP_LOSS = -0.08;
const STAGNATION_SLOTS = 400;      // no progress by then -> leave
const STAGNATION_RET = 0.02;
const MAX_HOLD_SLOTS = 800;
const BUY_SLIPPAGE_BPS = 900;
const SELL_SLIPPAGE_BPS = 3000;
const MAX_BUYS_PER_BATCH = 2;

// ---- per-mint tracking ----------------------------------------------------
interface Snap { slot: number; price: number }
interface Flow { slot: number; buy: boolean; sol: number; user: string }
interface Track {
  snaps: Snap[];
  flows: Flow[];
  firstPrice: number;
  peakPrice: number;
  lastSlot: number;
}
interface Held {
  entrySlot: number;
  entryPrice: number;
  peakRet: number;
  sellSentSlot: number;
}

const tracks = new Map<string, Track>();
const held = new Map<string, Held>();
const traded = new Set<string>();   // mints already round-tripped or bought
let batchesSeen = 0;

function priceOf(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function realSol(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  return c ? Number(c.real_quote_reserves) / SOL : 0;
}

// Price at or before `slot - back`, from the snapshot trail; 0 if unknown.
function priceBack(track: Track, slot: number, back: number): number {
  const target = slot - back;
  const snaps = track.snaps;
  let lo = 0;
  let hi = snaps.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (snaps[mid].slot <= target) {
      found = snaps[mid].price;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

function ingest(state: BotState, batch: Batch): Set<string> {
  const touched = new Set<string>();
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent') continue;
    touched.add(e.mint);
    let track = tracks.get(e.mint);
    const price = priceOf(state, e.mint);
    if (!track) {
      track = { snaps: [], flows: [], firstPrice: price, peakPrice: price, lastSlot: e.slot };
      tracks.set(e.mint, track);
    }
    track.lastSlot = e.slot;
    if (price > track.peakPrice) track.peakPrice = price;
    if (price > 0) track.snaps.push({ slot: e.slot, price });
    track.flows.push({
      slot: e.slot,
      buy: e.is_buy,
      sol: Number(BigInt(e.quote_amount)) / SOL,
      user: e.user,
    });
    // Prune history older than the windows we ever look at.
    const cutoff = e.slot - 2600;
    while (track.snaps.length > 2 && track.snaps[1].slot < cutoff) track.snaps.shift();
    while (track.flows.length > 0 && track.flows[0].slot < cutoff) track.flows.shift();
  }
  return touched;
}

interface Candidate { mint: string; tier: number; score: number; price: number }

function evaluate(state: BotState, mint: string, slot: number): Candidate | null {
  const curve = state.curves.get(mint);
  const track = tracks.get(mint);
  if (!curve || !track || curve.complete) return null;
  if (curve.trades < MIN_TRADES) return null;
  const real = realSol(state, mint);
  if (real < MIN_REAL_SOL || real > MAX_REAL_SOL) return null;
  const price = priceOf(state, mint);
  if (price <= 0) return null;
  // Blow-off guard: too far above where we first saw it.
  if (track.firstPrice > 0 && price / track.firstPrice > 14) return null;

  const longAgo = priceBack(track, slot, LOOKBACK_LONG);
  const shortAgo = priceBack(track, slot, LOOKBACK_SHORT);
  if (longAgo <= 0 || shortAgo <= 0) return null;
  const momLong = price / longAgo - 1;
  const momShort = price / shortAgo - 1;
  if (momLong > MOM_LONG_MAX) return null;
  if (momShort > 0.45) return null; // vertical in the short window: chasing
  const drawdown = track.peakPrice > 0 ? price / track.peakPrice - 1 : 0;

  let buySol = 0;
  let sellSol = 0;
  let biggestSell = 0;
  const buyers = new Set<string>();
  const since = slot - LOOKBACK_LONG;
  for (const f of track.flows) {
    if (f.slot < since) continue;
    if (f.buy) {
      buySol += f.sol;
      buyers.add(f.user);
    } else {
      sellSol += f.sol;
      if (f.sol > biggestSell) biggestSell = f.sol;
    }
  }
  const flow = buySol + sellSol;
  if (flow <= 0) return null;
  const pressure = buySol / flow;
  // A single large dump inside the window is a distribution warning.
  if (biggestSell > 0.35 * Math.max(buySol, 0.001) && biggestSell > 0.8) return null;

  // Tier A1, dip buy: deep drawdown from the seen peak on a curve that
  // still holds real SOL, with buy pressure back and price turning up.
  const dipBuy =
    drawdown <= -DIP_DRAWDOWN && real >= DIP_MIN_REAL_SOL &&
    pressure >= DIP_PRESSURE && momShort >= DIP_REBOUND && buyers.size >= 4;
  // Tier A2, clean accumulation: no sellers at all in the window.
  const noSellers =
    sellSol === 0 && buySol >= NO_SELLER_BUY_SOL && momLong >= 0.10 &&
    buyers.size >= 4;
  const tierA = dipBuy || noSellers;
  // Tier B, strong momentum only, sized small.
  const tierB =
    momLong >= TIER_B_MOM && momShort >= MOM_SHORT_MIN &&
    pressure >= TIER_B_PRESSURE && buySol >= BUY_SOL_MIN &&
    buyers.size >= TIER_B_BUYERS && real >= 10;
  const tierC =
    real >= GRIND_MIN_REAL_SOL && momLong > 0 && momLong < 0.30 &&
    pressure >= GRIND_PRESSURE && buyers.size >= 6;
  if (!tierA && !tierB && !tierC) return null;

  const score =
    (dipBuy ? -drawdown : 0) + (noSellers ? 0.4 : 0) +
    Math.min(Math.max(momLong, 0), 0.8) + (pressure - 0.5) * 2 +
    Math.min(buyers.size, 20) * 0.02 + Math.min(buySol, 6) * 0.05 +
    Math.min(real, 40) * 0.004;
  return { mint, tier: tierA ? 0 : tierB ? 1 : 2, score, price };
}

function exitOrders(state: BotState, slot: number): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    const h = held.get(mint);
    if (!h) continue;
    if (h.sellSentSlot >= 0 && slot - h.sellSentSlot < 8) continue; // in flight
    const price = priceOf(state, mint);
    if (price <= 0 || h.entryPrice <= 0) continue;
    const ret = price / h.entryPrice - 1;
    if (ret > h.peakRet) h.peakRet = ret;
    const age = slot - h.entrySlot;
    const curve = state.curves.get(mint);
    const shouldSell =
      (curve !== undefined && curve.complete) ||
      ret >= TAKE_PROFIT ||
      ret <= STOP_LOSS ||
      (h.peakRet >= TRAIL_ARM && ret <= h.peakRet - TRAIL_GAP) ||
      (age >= STAGNATION_SLOTS && ret < STAGNATION_RET) ||
      age >= MAX_HOLD_SLOTS;
    if (!shouldSell) continue;
    h.sellSentSlot = slot;
    orders.push({
      side: 'sell',
      mint,
      token_amount: pos.token_amount,
      max_slippage_bps: SELL_SLIPPAGE_BPS,
    });
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    batchesSeen += 1;
    const touched = ingest(state, batch);
    const orders: OrderInput[] = exitOrders(state, batch.slot);

    // Reconcile held bookkeeping with fills: a mint no longer held and with
    // no pending order is finished.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) {
        let pending = false;
        for (const p of state.pending.values()) if (p.order.mint === mint) pending = true;
        if (!pending && batchesSeen > 1) held.delete(mint);
      }
    }

    const openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (openSlots <= 0) return orders;

    const candidates: Candidate[] = [];
    for (const mint of touched) {
      if (traded.has(mint) || state.positions.has(mint)) continue;
      const c = evaluate(state, mint, batch.slot);
      if (c) candidates.push(c);
    }
    candidates.sort((a, b) => a.tier - b.tier || b.score - a.score || (a.mint < b.mint ? -1 : 1));

    let buys = 0;
    for (const c of candidates) {
      if (buys >= Math.min(MAX_BUYS_PER_BATCH, openSlots)) break;
      const capSol = Number(state.maxBuyLamports(c.mint)) / SOL;
      const wanted =
        c.tier === 0 ? SIZE_A_MAX_SOL : c.tier === 1 ? SIZE_B_MAX_SOL : SIZE_C_MAX_SOL;
      const sizeSol = Math.min(wanted, capSol * 0.92);
      if (sizeSol < SIZE_MIN_SOL) continue;
      const lamports = BigInt(Math.floor(sizeSol * SOL));
      if (lamports > state.freeCashLamports() - state.txFeeLamports() * 4n) continue;
      traded.add(c.mint);
      held.set(c.mint, {
        entrySlot: batch.slot,
        entryPrice: c.price,
        peakRet: 0,
        sellSentSlot: -1,
      });
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: lamports,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      buys += 1;
    }
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
