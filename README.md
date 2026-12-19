# AMM DEX — Uniswap V2-Style Constant-Product Market Maker

An educational, from-scratch implementation of the core Uniswap V2 mechanics
in Solidity ^0.8.20: a factory that creates one pair per token pair, and a
pair contract that **is** its own LP token (ERC-20), holds reserves, prices
swaps on the constant-product curve `x * y = k` with a 0.3% fee, and keeps a
TWAP price accumulator.

**This is a teaching model, NOT audited production code.** See
[Limitations](#limitations) before even thinking about real funds.

## Contracts

| Contract | What it does |
|---|---|
| `contracts/AMMFactory.sol` | Creates pairs — exactly one per unordered token pair. `getPair` resolves in both directions; `allPairs` lists every pair created. Duplicate creation reverts. |
| `contracts/AMMPair.sol` | The pool + LP token in one contract. `addLiquidity`, `removeLiquidity`, `swap` (exact-in, min-out), `getReserves`, `getAmountOut`, `price0CumulativeLast` / `price1CumulativeLast` TWAP accumulators. Self-contained — no external imports. |
| `contracts/MockERC20.sol` | Minimal mintable ERC-20 for local testing. Anyone can mint — test only. |

## How it works

- **First liquidity** mints `sqrt(amount0 * amount1)` LP tokens, minus
  `MINIMUM_LIQUIDITY` (1000 wei) permanently locked at the zero address —
  the standard defense against the first-depositor inflation attack.
- **Later deposits** mint pro-rata: `min(amount0 * supply / reserve0,
  amount1 * supply / reserve1)`.
- **Swaps** price off the curve with the fee on the input:
  `amountOut = (amountIn * 997 * reserveOut) / (reserveIn * 1000 + amountIn * 997)`.
  The fee stays in the pool, so `k` grows with every trade and LPs earn it.
  A V2-style adjusted-balance invariant check runs on every swap.
- **Removing liquidity** burns LP and returns the pro-rata share of both
  tokens.
- **TWAP**: on every interaction, if time has passed with live reserves, the
  spot price (UQ112x112 fixed point) is accumulated per second into
  `price0CumulativeLast` / `price1CumulativeLast` — the raw material a
  consumer contract would difference over a window to get a
  time-weighted average price.

Worked example from the test suite: pool of 1,500 token0 / 6,000 token1,
swapping in 100 token0 returns exactly
`373945114709007938988` wei of token1 (≈ 373.945), moves reserves to
1,600 / 5,626.05, and increases `k`.

## Demo front-end (`frontend/`)
A working AMM dApp UI for the pair contracts: MetaMask connect, pair
resolution via the factory (`getPair`) or a pasted pair address, live
reserves and spot price, a swap panel with `getAmountOut` quotes
(min-out set to 99% of the quote), and a liquidity panel — add both
tokens with automatic approvals, remove by LP amount, LP balance shown.
Static HTML + ethers v6 — open `frontend/index.html`, deploy the factory
and a pair on a testnet (Sepolia / BNB Testnet / Base Sepolia), paste the
addresses, and trade. Testnet demo only — paste your own deployed
addresses; no real funds.

## Run the tests

```bash
npm install
npm test
```

Compiles with solc 0.8.20 and runs against a local Ganache chain
(ethers v6). **28/28 checks pass** — see `TEST-REPORT.md`.

Covered: pair creation + duplicate prevention (both orderings), first-mint
LP math including the minimum-liquidity lock, proportional second deposit,
swap output asserted to the wei against an independent recomputation of the
formula, price movement and `k` growth after a swap, min-output and
wrong-token reverts, TWAP accumulator growth over a simulated hour,
pro-rata removal for both tokens, and zero-amount reverts.

## Limitations

Deliberately simplified versus production Uniswap V2 — stated plainly:

- **Not audited.** Do not hold real funds with this code.
- **No router contract**: liquidity is pulled directly from the caller in
  the exact amounts given (no optimal-amount quoting), and swaps are
  exact-input only, paid to the caller (no `to` recipient parameter).
- **No flash swaps.**
- **TWAP accumulator only** — there is no oracle consumer, no observation
  ring buffer, and no oracle hardening. Do not use these prices to secure
  value without a properly designed oracle layer.
- Fee is fixed at 0.3%; there is no protocol-fee switch (`feeTo`).
- Reserves are stored as full `uint256` rather than V2's packed `uint112`
  pair — clarity over gas golf.
- Functional tests only — not a security audit, not fuzzed, not formally
  verified.

## Status

- [x] Written, self-contained (pair + factory + mock token)
- [x] Compile clean, solc 0.8.20
- [x] Tested Dec 19, 2026 — 28/28 pass
- [x] Published to GitHub Dec 19, 2026
- [x] Demo front-end (MetaMask swap + liquidity UI) added Dec 19, 2026
- [ ] Testnet deployment — owner's wallet step
