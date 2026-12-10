# btc-ledger-bot

Entry for the make.fun bounty **BTC Ledger: Trade 3 Assets, Keep the Most
BTC** (`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).

A confirmed-trend rider with a portfolio drawdown guard: it buys 33% of
total holdings into ETH, SOL or RAY (quoted in BTC) only once the 12-candle
EMA clears the 26-candle EMA by 0.30%, holds through ordinary noise, and
sells everything if total holdings fall 3% below their peak. See
[STRATEGY.md](STRATEGY.md) for the full reasoning and practice-window
results.

Run it as the grader does:

```sh
node main.ts   # Node 22.18+; reads candle lines on stdin, answers on stdout
```

## Files

- `main.ts` — the bot (single file, no dependencies)
- `STRATEGY.md` — how it decides
- `LICENSE` — MIT
- `.makefun/owner.json` — claim file naming the entry's payout wallet
