# Strategy: confirmed-trend rider with a drawdown guard

## What it does

The bot trades ETH, SOL and RAY against BTC on 15-minute candles, starting
from 1 BTC of paper money. It answers each candle line with exactly one
decision (`hold`, `buy` or `sell` with a whole percent of total holdings).

## Entry: only a confirmed uptrend

Per asset it keeps a fast EMA (12 candles) and a slow EMA (26 candles) over
closes. It buys **33% of total holdings** when the fast EMA clears the slow
EMA by at least **0.30%** — a trend that has actually formed, not a one-candle
wobble. It does not buy at the open of the window, and it does not chase a
single green candle.

Why: on the practice window (2026-12-01 to 2026-12-04) the first 48 hours
were flat and all the gains came in the last 24 hours. Buying at the open
rides the flat chop and its ~2.5% drawdown; waiting for confirmation skips
most of that and still catches the rally. In a sustained downtrend the
confirmation rarely fires at all, so the bot mostly stays in BTC.

## Exit: one guard, no whipsaw

There is exactly one exit: the **portfolio drawdown guard**. The bot tracks
total holdings E (BTC balance + positions at latest closes) and its peak.
When E falls **3% below its peak**, it sells 100% of every position it still
holds.

- 3% is wider than the ~2.5% drawdown ordinary 15-minute noise produced on
  the practice window, so the guard does not fire on chop. Tighter guards
  (0.5–2%) were tested and scored worse: they exited during the flat first
  half and never got back in.
- While holdings stay under the guard line the bot holds and cannot re-enter,
  so it cannot buy straight back into the dip it just exited. Re-entry needs
  holdings back within 3% of the peak *and* a confirmed uptrend.
- There is deliberately **no** exit on an EMA cross down: tested variants
  that sold on cross-downs churned (up to 26 trades) and scored worse,
  because 15-minute EMA crosses flip constantly in chop.

## Position sizing

One position per asset, at most three, each bought with 33% of total
holdings — so at most ~99% is ever invested and at least a little BTC stays
free. A buy the replay would reject (spend above the free BTC balance) is
never sent: the bot mirrors the ledger (below) and checks before deciding.

## Ledger mirror

The replay never tells the bot its balance, so the bot rebuilds it from the
stream: a pending order fills at the open of its asset's next candle (the
next line for that asset, exactly 15 minutes later); a later line means the
order was rejected and nothing changed. From fills, opens and closes it
tracks the exact BTC balance, quantities and total holdings with BigInt
arithmetic (pBTC), exactly as the grader's engine does. Only the EMAs use
floating point, and the EMA recurrence is a pure function of the closes.

## Determinism

No randomness, no clock, no network, no environment reads. The same candle
stream always produces the same answers, so the two graded runs match.

## Practice-window result (local grade, kit's dev data)

- Score **1.0504 BTC** (final 1.0713 BTC, worst drawdown 1.95%, 3 trades)
  vs the hold baseline's 1.0000 BTC (0 trades, not prize-eligible) and the
  house momentum baseline's 0.6209 BTC (440 trades).
- The same rules on the time-reversed practice window (a sustained
  downtrend) score 0.9724 BTC with 2 trades: the confirmation filter keeps
  it mostly out and the guard caps the loss.

Practice scores do not count toward the places; the final window
(2026-12-11 to 2026-12-14) is unseen. The design above was chosen for
robustness across up, down and flat regimes rather than for the best
practice-window number: the highest practice score found in testing (a
static buy-and-hold at 1.0544) was rejected because it falls to 0.9340 on
the reversed window.

## Verified with the kit's own grader (2026-12-10)

The kit CLI's local grade (`grade-local`, the same dev data the server
regrades on) reproduces the simulator exactly:

- Score **1.0504 BTC** (final 1.0713 BTC, worst drawdown 1.9513%, 3 trades:
  one buy each into ETH, SOL and RAY), 0 of 864 decisions rejected, fees
  0.00618 BTC, "bar met".
- A second L1 regrade reproduced the action log byte for byte
  (`action_log_sha256 a557f096…`), so the bot is fully deterministic; the
  result hash will differ on the server only because its grader runs a
  different Node version — the score is what matters.

A re-run of the full EMA sweep on 2026-12-10 confirmed the parameters:
faster/shorter variants (e.g. EMA 8/26 with no confirmation) score a little
higher on the practice window (1.0574) but fall to 0.9262 on the reversed
window, against 0.9724 for the chosen 12/26 with 0.30% confirmation — so
the chosen parameters stand.
