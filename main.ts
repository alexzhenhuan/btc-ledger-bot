// BTC Ledger bot: confirmed-trend rider with a portfolio drawdown guard.
//
// Idea (see STRATEGY.md): only buy an asset once its fast EMA is clearly above
// its slow EMA (a confirmed uptrend, not a wobble), hold through ordinary noise,
// and sell everything when total holdings fall 3% below their peak. No
// cross-down exits (they whipsawed in testing), no randomness, no clocks, no
// network: the two graded runs always answer every line identically.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line in, exactly one
// decision per line out: {"action":"hold"} | {"action":"buy","pct":N} |
// {"action":"sell","pct":N}, N a whole number 20..100.
//
// The bot mirrors the replay's ledger from the stream alone, so it always knows
// its exact BTC balance, positions and total holdings:
//   - A pending order fills at the open of its asset's next candle (the next
//     line for that asset, exactly 15 minutes later); a later line means the
//     order was rejected and nothing changed.
//   - Total holdings E = BTC balance + every position at its latest close.
//   - All money math is BigInt (pBTC); only the EMAs use floats, and the EMA
//     recurrence is a pure function of the closes, so it is deterministic.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const FEE_NUM = 9_970n; // after a 0.3% fee: x * 9970 / 10000
const FEE_DEN = 10_000n;
const BUY_PCT = 33;
const GUARD_BPS = 300; // sell everything at 3% below the equity peak
const FAST_N = 12;
const SLOW_N = 26;
const CONFIRM_BPS = 30; // fast EMA must clear slow EMA by 0.30%
const HOLD = '{"action":"hold"}\n';
const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];

const value = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

/** One asset's EMA pair, updated on every close. */
class Ema {
  private k: number;
  private v: number | null = null;
  constructor(n: number) {
    this.k = 2 / (n + 1);
  }
  update(x: number): number {
    this.v = this.v === null ? x : this.v + this.k * (x - this.v);
    return this.v;
  }
}

interface Pending {
  side: 'buy' | 'sell';
  amount: bigint; // a buy's spend (pBTC), or a sell's quantity
  t: number;
}

/** Ledger mirror: balances, positions and pending orders, from the lines seen. */
class Mirror {
  btc: bigint = PBTC;
  qty = new Map<Asset, bigint>(ASSETS.map((a) => [a, 0n]));
  latest = new Map<Asset, bigint>();
  pending = new Map<Asset, Pending>();
  peak: bigint = PBTC;

  /** Apply this asset's pending fill (if any) at this candle's open, then record its close. */
  onLine(asset: Asset, t: number, open: bigint, close: bigint): void {
    const p = this.pending.get(asset);
    if (p !== undefined) {
      if (t === p.t + STEP_MS) {
        if (p.side === 'buy') {
          const q = (afterFee(p.amount) * PBTC) / open;
          if (q > 0n) {
            this.btc -= p.amount;
            this.qty.set(asset, this.qty.get(asset)! + q);
          }
        } else {
          const gross = value(p.amount, open);
          this.btc += afterFee(gross);
          this.qty.set(asset, this.qty.get(asset)! - p.amount);
        }
      }
      // A later line means the order was rejected (no candle); either way it is gone.
      this.pending.delete(asset);
    }
    this.latest.set(asset, close);
  }

  equity(): bigint {
    let e = this.btc;
    for (const a of ASSETS) {
      const q = this.qty.get(a)!;
      if (q > 0n) e += value(q, this.latest.get(a)!);
    }
    return e;
  }

  /** Record a buy/sell decision as pending, mirroring the replay's acceptance. */
  noteDecision(asset: Asset, side: 'buy' | 'sell', pct: number, close: bigint): void {
    const e = this.equity();
    const want = (e * BigInt(pct)) / 100n;
    if (side === 'buy') {
      let waiting = 0n;
      for (const p of this.pending.values()) if (p.side === 'buy') waiting += p.amount;
      if (want > this.btc - waiting) return; // rejected: insufficient_btc
      this.pending.set(asset, { side: 'buy', amount: want, t: 0 }); // t set by caller
    } else {
      const left = this.qty.get(asset)!;
      if (left <= 0n) return; // rejected: no_position
      const q = (want * PBTC) / close;
      if (q === 0n) return; // rejected: zero_qty
      this.pending.set(asset, { side: 'sell', amount: q >= left ? left : q, t: 0 });
    }
  }
}

const mirror = new Mirror();
const emas = new Map<Asset, { fast: Ema; slow: Ema }>(
  ASSETS.map((a) => [a, { fast: new Ema(FAST_N), slow: new Ema(SLOW_N) }]),
);

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const o = BigInt(open);
  const k = BigInt(close);
  mirror.onLine(a, t as number, o, k);
  const e = mirror.equity();
  if (e > mirror.peak) mirror.peak = e;

  const em = emas.get(a)!;
  const f = em.fast.update(Number(k));
  const s = em.slow.update(Number(k));
  const confirmed = f > s && (f - s) * 10_000 > s * CONFIRM_BPS;

  // Drawdown guard: equity 3% below its peak -> sell everything held.
  // While equity stays under the guard line the bot holds (no re-entry until
  // holdings recover to within 3% of the peak), so it cannot buy back into
  // the same dip it just exited.
  if (e * 10_000n < mirror.peak * (10_000n - BigInt(GUARD_BPS))) {
    if (mirror.qty.get(a)! > 0n) {
      mirror.noteDecision(a, 'sell', 100, k);
      const p = mirror.pending.get(a);
      if (p !== undefined) {
        p.t = t as number;
        return '{"action":"sell","pct":100}\n';
      }
    }
    return HOLD;
  }
  // Confirmed uptrend and flat in this asset -> buy a third of holdings.
  if (mirror.qty.get(a)! === 0n && confirmed) {
    mirror.noteDecision(a, 'buy', BUY_PCT, k);
    const p = mirror.pending.get(a);
    if (p !== undefined) {
      p.t = t as number;
      return `{"action":"buy","pct":${BUY_PCT}}\n`;
    }
    return HOLD;
  }
  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const out = decide(line);
  if (!process.stdout.write(out)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
