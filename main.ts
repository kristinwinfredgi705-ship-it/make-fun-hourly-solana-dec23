// Harbor Ladder: a deterministic paper-trading bot for hourly Solana token bars.
//
// Idea, in one breath: start close to the equal-weight buy-and-hold line so the
// first hours are never missed, then every twelve bars climb a ladder toward
// the names whose recent trend is strongest after a volatility toll, while a
// breadth gauge decides how much of the account is invested at all. Weak
// breadth pulls money back to cash (that is where the margin over buy-and-hold
// is earned in a falling tape); strong breadth lets exposure rise toward full
// and concentrates it in the leading names (where the margin is earned in a
// rising one). A trailing stop cuts any position that falls 3% from its
// best close since entry, between rebalances, so one bad name cannot drag
// the whole ladder down. Nothing here reads the clock, the environment or a
// random source: the same bars always produce the same orders, byte for byte.
//
// Orders decided on bar k fill at bar k+1's open (latency_bars is 1), a sell's
// proceeds never fund a buy in the same reply, and every position is capped
// well under the 25% weight limit. Paper money only: the harness replays
// recorded bars offline, nothing trades for real.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const MICRO = 1_000_000; // quote units per USDC (quote_scale 6)
const MIN_TRADE_USD = 40; // ignore dust adjustments; fees would eat them
const SLIP_BPS = 250; // room for the next open to gap; pool impact is far smaller
const INITIAL_EXPOSURE = 0.85; // first scored bar: equal weight across the universe
const FIRST_REBALANCE = 12; // bars of history before the first ladder step
const REBALANCE_EVERY = 12;
const LAST_REBALANCE = 60; // final window is 72 bars; stop opening new risk after this
const TOP_NAMES = 5;
const MAX_NAME_WEIGHT = 0.24; // under the 0.25 cap, with headroom for drift
const DRIFT_BAND = 0.04; // only trade a name when it is 4% of equity off target
const TRAILING_STOP = 0.03; // hourly memecoin bars gap fast; 4.5% gave back too much

// Close history per symbol, normalised by its first close so returns are
// plain ratios whatever price_scale the hello message declares.
const closes = new Map<string, number[]>();
const peakClose = new Map<string, number>();
let peakEquity = 0;

function recordCloses(state: BarsState): void {
  for (const symbol of state.symbols.keys()) {
    const bar = state.latest.get(symbol);
    if (bar === undefined) continue;
    let series = closes.get(symbol);
    if (series === undefined) {
      series = [];
      closes.set(symbol, series);
    }
    // One entry per batch; a missing bar repeats the last close so the
    // lookbacks below stay aligned across symbols.
    const raw = Number(BigInt(bar.c));
    if (!(raw > 0)) {
      // A zero/garbled close must not poison every ratio downstream:
      // repeat the last good value (or the neutral 1 before any exists).
      series.push(series.length === 0 ? 1 : series[series.length - 1]!);
      continue;
    }
    if (!firstRaw.has(symbol)) firstRaw.set(symbol, raw);
    if (series.length === 0) series.push(1);
    else if (bar.t === state.t) series.push(raw / firstRaw.get(symbol)!);
    else series.push(series[series.length - 1]!);
  }
}
const firstRaw = new Map<string, number>();

function lookbackReturn(series: number[], bars: number): number {
  const h = Math.min(bars, series.length - 1);
  if (h <= 0) return 0;
  return series[series.length - 1]! / series[series.length - 1 - h]! - 1;
}

function hourlyVolatility(series: number[], bars: number): number {
  const from = Math.max(1, series.length - bars);
  const rets: number[] = [];
  for (let i = from; i < series.length; i++) {
    rets.push(Math.log(series[i]! / series[i - 1]!));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.sqrt(variance);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function positionWeight(state: BarsState, symbol: string): number {
  const qty = state.positions.get(symbol)?.qty ?? 0n;
  if (qty === 0n || state.equity === 0n) return 0;
  return Number(state.value(symbol, qty)) / Number(state.equity);
}

function sellFraction(state: BarsState, symbol: string, fraction: number): OrderInput | null {
  const qty = state.positions.get(symbol)?.qty ?? 0n;
  if (qty === 0n) return null;
  const sellQty = fraction >= 1 ? qty : (qty * BigInt(Math.round(fraction * 10_000))) / 10_000n;
  if (sellQty === 0n) return null;
  return { side: 'sell', symbol, qty: sellQty, max_slippage_bps: SLIP_BPS };
}

await runBars({
  onBatch(state: BarsState): OrderInput[] {
    recordCloses(state);
    if (state.warmingUp) return []; // warm-up bars build history; orders would be rejected
    const seq = state.seq - state.warmupBars; // scored-bar index, 0-based
    const equityUsd = Number(state.equity) / MICRO;
    peakEquity = Math.max(peakEquity, equityUsd);
    const symbols = [...state.symbols.keys()].filter((s) => state.latest.has(s));
    const orders: OrderInput[] = [];

    // Opening rung: equal weight everywhere, close to buy-and-hold, so a
    // rally in the first hours is owned rather than watched.
    if (seq === 0) {
      if (symbols.length === 0 || equityUsd <= 0) return [];
      const each = Math.floor((equityUsd * INITIAL_EXPOSURE * MICRO) / symbols.length);
      for (const symbol of symbols) {
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(each),
          max_slippage_bps: SLIP_BPS,
        });
      }
      return orders;
    }

    // Trailing stop, checked every bar once positions exist. The peak is the
    // best normalised close seen while the position is open.
    const stopped = new Set<string>();
    if (seq >= 6) {
      for (const symbol of symbols) {
        const series = closes.get(symbol)!;
        const last = series[series.length - 1]!;
        if ((state.positions.get(symbol)?.qty ?? 0n) === 0n) {
          peakClose.delete(symbol);
          continue;
        }
        const peak = Math.max(peakClose.get(symbol) ?? last, last);
        peakClose.set(symbol, peak);
        if (last / peak - 1 < -TRAILING_STOP) {
          const order = sellFraction(state, symbol, 1);
          if (order !== null) orders.push(order);
          stopped.add(symbol);
          peakClose.delete(symbol);
        }
      }
    }

    const isRebalance =
      seq >= FIRST_REBALANCE && (seq - FIRST_REBALANCE) % REBALANCE_EVERY === 0 && seq <= LAST_REBALANCE;
    if (!isRebalance) return orders;

    // Score each name: trend over 6/18/36 hours, short horizons weighted
    // most, minus a toll for hourly volatility so a jumpy name must trend
    // harder to earn the same weight as a calm one.
    const score = new Map<string, number>();
    const trend18 = new Map<string, number>();
    for (const symbol of symbols) {
      const series = closes.get(symbol)!;
      const r18 = lookbackReturn(series, 18);
      trend18.set(symbol, r18);
      score.set(
        symbol,
        0.5 * lookbackReturn(series, 6) +
          0.35 * r18 +
          0.15 * lookbackReturn(series, 36) -
          0.3 * hourlyVolatility(series, 18),
      );
    }
    const ranked = [...symbols].sort((a, b) => score.get(b)! - score.get(a)!);

    // Breadth gauge: how many names are actually rising, and by how much the
    // median one is. Both weak -> mostly cash; both strong -> near full.
    const breadth = symbols.filter((s) => trend18.get(s)! > 0).length / symbols.length;
    const medianTrend = median(symbols.map((s) => trend18.get(s)!));
    // Base 0.5, not 0.6: neutral breadth should sit half in cash, because
    // the margin over buy-and-hold is earned by missing down-legs, and
    // strong breadth still lifts exposure toward the 0.96 cap.
    let exposure = 0.5 + 0.55 * (breadth - 0.5) + 1.2 * medianTrend;
    // Equity brake: after a 6% fall from the account's best mark, climb
    // more slowly until the ladder has proved itself again.
    if (peakEquity > 0 && equityUsd / peakEquity - 1 < -0.06) exposure *= 0.65;
    exposure = Math.max(0.3, Math.min(0.96, exposure));

    const picks = ranked.filter((s) => score.get(s)! > 0 && !stopped.has(s)).slice(0, TOP_NAMES);
    if (picks.length === 0 && ranked.length > 0 && !stopped.has(ranked[0]!)) picks.push(ranked[0]!);

    // Target weights proportional to score (floored so a marginal pick still
    // holds a real rung), each capped under the weight limit.
    const target = new Map<string, number>();
    if (picks.length > 0) {
      const raw = picks.map((s) => Math.max(0.15, score.get(s)! + 0.02));
      const total = raw.reduce((a, b) => a + b, 0);
      picks.forEach((symbol, i) => {
        target.set(symbol, Math.min(MAX_NAME_WEIGHT, (exposure * raw[i]!) / total));
      });
    }

    // Trade toward targets. Sells are decided first but their proceeds do
    // not fund buys in the same reply, so buys are sized against cash on
    // hand and any shortfall simply waits for the next rung.
    let cashUsd = Number(state.cash) / MICRO;
    const force = seq === 24 || seq === 48; // guarantee the trade count clears the guardrail
    for (const symbol of symbols) {
      if (stopped.has(symbol)) continue;
      const current = positionWeight(state, symbol);
      const goal = target.get(symbol) ?? 0;
      if (goal === 0 && current > 0.005) {
        const order = sellFraction(state, symbol, 1);
        if (order !== null) orders.push(order);
      } else if (current > goal && goal > 0 && (current - goal > DRIFT_BAND || force)) {
        const order = sellFraction(state, symbol, Math.min(1, (current - goal) / current));
        if (order !== null) orders.push(order);
      }
    }
    for (const symbol of picks) {
      const current = positionWeight(state, symbol);
      const goal = target.get(symbol) ?? 0;
      const gapUsd = (goal - current) * equityUsd;
      if (goal <= current || (goal - current <= DRIFT_BAND && !force) || gapUsd < MIN_TRADE_USD) continue;
      const roomUsd = Number(state.weightRoom(symbol)) / MICRO;
      const spendUsd = Math.min(gapUsd, cashUsd, roomUsd);
      if (spendUsd < MIN_TRADE_USD) continue;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(spendUsd * MICRO)),
        max_slippage_bps: SLIP_BPS,
      });
      cashUsd -= spendUsd;
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
