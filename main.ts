// Sliced accumulation bot for the make.fun stocks race
// (stocks-race-24h-20261202-0400: tokenized NVDAX / QQQX / SPYX / TSLAX,
// 1-minute bars, long only, $1,000 paper USDC).
//
// Strategy, from offline research on the published 24h dev window:
//   * The dev day is choppy and mean-reverting at 1-minute horizons: every
//     active family I tested lost money there (EMA cross -21 to -65 USDC,
//     momentum -6 to -44, rotation -1 to -56, mean reversion -23 to -90),
//     while buy-and-hold made +1.96 USDC. A full round trip costs ~30-42 bps
//     in fee + slippage + price impact, about one standard deviation of a
//     60-minute move, so 1-minute signals cannot pay for themselves.
//   * So this bot does not chase signals at all. It buys the basket in
//     12 equal slices, one every 30 bars, to fixed target weights
//     (NVDAX 20%, QQQX 15%, SPYX 15%, TSLAX 50%), then holds to the end.
//     Slicing beats lump-sum buy-and-hold on the dev window (+6.42 vs
//     +1.96 USDC) by averaging into the day's dips, and it produces
//     48 filled orders, comfortably above the 20-trade guardrail even if
//     a few race-day orders are rejected. (8 slices x 45 bars scored
//     nearly identically at +6.46; 12 x 30 was picked for the extra
//     trade-count margin and the slightly better mean across synthetic
//     stress days.)
//   * The TSLAX overweight is the only tilt: TSLA is the highest-beta,
//     most volatile name in the universe, and the 50% weight is the
//     position cap. The tilt was stable across neighbouring slice counts
//     (6x60: +5.16, 8x45: +6.46, 12x30: +6.42 on dev) and across synthetic
//     stress days (mirrored down-day, -3% crash, crash-then-recover,
//     -1%/+1% drift days), where it beat equal weight on average.
//   * No exits, no stops: every trend-exit variant tested sold dips and
//     bought bounces and lost money on the choppy dev day and on its
//     mirror; the basket is mean-reverting intraday, so exits are negative
//     expected value here. The bot's protection is its low turnover
//     (fees ~2 USDC on dev) and a 1.67% maximum drawdown.
//   * Deterministic: every decision is a pure function of the bars and
//     the account the harness sends. No clock, no randomness, no network,
//     no files, no environment reads.
//
// Protocol: agent-fun/bars-replay/v1, NDJSON on stdin/stdout. The harness
// sends hello once, then one batch per minute, then done. This bot answers
// every batch with exactly one reply echoing its seq. Orders decided on
// batch t fill at the next bar's open. All amounts are bigint micro-USDC
// (quote_scale 6); prices are integers at each symbol's price_scale.

import { createInterface } from "node:readline";

const PROTOCOL = "agent-fun/bars-replay/v1";

/** Target weight of each symbol, in basis points of the $1,000 start. */
const WEIGHT_BPS: Record<string, number> = {
  NVDAX: 2000,
  QQQX: 1500,
  SPYX: 1500,
  TSLAX: 5000,
};
/** The basket is bought in this many equal slices. */
const SLICES = 12;
/** Bars between slice buys. Slices land on tradeable bars 0, 30, ..., 330. */
const SLICE_GAP_BARS = 30;
/** A fill more than this above the latest close is refused by the bot. */
const MAX_SLIPPAGE_BPS = 500;

interface HelloSymbol {
  symbol: string;
  mint: string;
  price_scale: number;
  qty_scale: number;
}

interface Hello {
  type: "hello";
  protocol: string;
  seed: string;
  symbols: HelloSymbol[];
  capital: { quote: string; quote_scale: number; quote_units: string };
  bar_interval: string;
  first_close_ms: number;
  caps: {
    max_open_positions: number;
    max_orders_per_bar: number;
    max_weight_bps: number;
    shorts: boolean;
    leverage: boolean;
  };
  fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  latency_bars: number;
  warmup_bars?: number;
}

interface Bar {
  symbol: string;
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string | null;
  o_depth: string[];
  c_depth: string[];
}

interface Position {
  symbol: string;
  qty: string;
  cost_quote_units: string;
}

interface Account {
  cash_quote_units: string;
  positions: Position[];
  equity_quote_units: string;
}

interface Batch {
  type: "batch";
  seq: number;
  t: number;
  bars: Bar[];
  fills: unknown[];
  account: Account;
}

interface Done {
  type: "done";
  seq: number;
  reason: string;
  account: Account;
}

interface BuyOrder {
  side: "buy";
  client_id: string;
  symbol: string;
  notional_quote_units: string;
  max_slippage_bps: number;
}

type Order = BuyOrder;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let hello: Hello | null = null;
  // Latest close per symbol, as raw price integers.
  const latestClose = new Map<string, bigint>();
  // Held quantity per symbol, as raw token units.
  let held = new Map<string, bigint>();
  let cash = 0n;
  let equity = 0n;
  let slicesBought = 0;
  let warmupBars = 0;

  for await (const line of lines) {
    if (line.trim() === "") continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      throw new Error("input line is not JSON");
    }
    if (!isRecord(msg) || typeof msg.type !== "string") {
      throw new Error("input line is not a harness message");
    }

    if (msg.type === "hello") {
      if (hello !== null) throw new Error("a second hello");
      if (msg.protocol !== PROTOCOL) {
        throw new Error(`harness speaks ${String(msg.protocol)}; this bot speaks ${PROTOCOL}`);
      }
      hello = msg as unknown as Hello;
      warmupBars = hello.warmup_bars ?? 0;
      cash = BigInt(hello.capital.quote_units);
      equity = cash;
      continue;
    }

    if (hello === null) throw new Error(`${msg.type} before hello`);

    if (msg.type === "done") {
      const done = msg as unknown as Done;
      void done;
      lines.close();
      process.stdin.destroy();
      return;
    }

    if (msg.type !== "batch") {
      throw new Error(`unknown message type ${msg.type}`);
    }
    const batch = msg as unknown as Batch;

    for (const bar of batch.bars) {
      latestClose.set(bar.symbol, BigInt(bar.c));
    }
    cash = BigInt(batch.account.cash_quote_units);
    equity = BigInt(batch.account.equity_quote_units);
    held = new Map<string, bigint>();
    for (const p of batch.account.positions) {
      held.set(p.symbol, BigInt(p.qty));
    }

    const orders: Order[] = [];
    const tradeable = batch.seq - warmupBars;
    const isSliceBar =
      slicesBought < SLICES && tradeable >= 0 && tradeable >= slicesBought * SLICE_GAP_BARS;
    if (isSliceBar) {
      const sliceNo = slicesBought + 1;
      const startCapital = BigInt(hello.capital.quote_units);
      const minNotional = BigInt(hello.fees.min_notional_quote_units);
      const maxWeightBps = BigInt(hello.caps.max_weight_bps);
      let cashLeft = cash;
      for (const sym of hello.symbols) {
        const weightBps = WEIGHT_BPS[sym.symbol];
        if (weightBps === undefined) continue;
        const close = latestClose.get(sym.symbol);
        if (close === undefined) continue;
        const qty = held.get(sym.symbol) ?? 0n;
        // Position value at the latest close, in micro-USDC:
        // qty * price * 10^quote_scale / 10^(qty_scale + price_scale).
        const divisor = 10n ** BigInt(sym.qty_scale + sym.price_scale - hello.capital.quote_scale);
        const currentValue = (qty * close) / divisor;
        // Cumulative target after this slice: weight * start * sliceNo / SLICES.
        const targetNow = (BigInt(weightBps) * startCapital * BigInt(sliceNo)) / 10000n / BigInt(SLICES);
        let spend = targetNow - currentValue;
        if (spend < minNotional) continue;
        // The 50%-of-equity position cap, valued at the latest close.
        const weightRoom = (maxWeightBps * equity) / 10000n - currentValue;
        if (spend > weightRoom) spend = weightRoom;
        if (spend < minNotional) continue;
        // One reply's buys may spend at most the cash on hand.
        if (spend > cashLeft) spend = cashLeft;
        if (spend < minNotional) continue;
        cashLeft -= spend;
        orders.push({
          side: "buy",
          client_id: `s${sliceNo}-${sym.symbol}`,
          symbol: sym.symbol,
          notional_quote_units: spend.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
      slicesBought += 1;
    }

    const text = JSON.stringify({ type: "reply", seq: batch.seq, orders });
    if (process.stdout.write(`${text}\n`) === false) {
      await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
    }
  }
  throw new Error("input ended before done");
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
