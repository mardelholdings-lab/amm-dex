# Test Report — AMM DEX

Run: Dec 19, 2026 · `npm install && npm test`
Toolchain: solc 0.8.20, Ganache (local chain), ethers v6
**Result: 28 passed, 0 failed**

## Compiled
AMMFactory, AMMPair, MockERC20 — clean, no errors.

## AMMFactory (6/6)
- PASS getPair(A,B) returns a pair
- PASS getPair(B,A) resolves to the same pair
- PASS allPairsLength is 1
- PASS duplicate pair (reversed order) (reverts)
- PASS identical-token pair (reverts)
- PASS pair token0/token1 are the two mock tokens

## AMMPair — first liquidity, 1000 token0 / 4000 token1 (4/4)
- PASS alice LP = sqrt(1000*4000) − MINIMUM_LIQUIDITY (2000 LP − 1000 wei)
- PASS MINIMUM_LIQUIDITY locked at zero address (1000 wei)
- PASS total LP supply = 2000
- PASS reserves are 1000 / 4000

## AMMPair — proportional second deposit, 500 / 2000 (3/3)
- PASS bob LP = 1000 (pro-rata)
- PASS total LP supply = 3000
- PASS reserves are 1500 / 6000

## AMMPair — swap 100 token0 in, 0.3% fee (7/7)
- PASS getAmountOut matches independent formula
- PASS swap demanding 1 wei more than the curve pays (reverts)
- PASS swap of a token not in the pair (reverts)
- PASS alice received exactly the formula output —
  373945114709007938988 wei (≈ 373.945 token1)
- PASS reserves after swap = 1600 / (6000 − out)
- PASS price moved: token0 now buys less token1 per unit
- PASS K grew (fee retained in the pool)

## AMMPair — TWAP accumulator (2/2)
- PASS price0CumulativeLast increased after time passed (+3600s simulated)
  and an interaction
- PASS price1CumulativeLast increased too

## AMMPair — remove liquidity, bob burns all 1000 LP (6/6)
- PASS bob got pro-rata token0 (exact wei vs pool balances / supply)
- PASS bob got pro-rata token1 (exact wei)
- PASS bob LP fully burned
- PASS reserves match remaining pool balances
- PASS remove zero liquidity (reverts)
- PASS add zero-amount liquidity (reverts)

## Notes
- Swap and removal amounts are asserted to the wei against independent
  BigInt recomputations in the test, not just against the contract's own
  view functions.
- Pair mutations are sent with an explicit gas limit: ethers v6 gas
  estimation against Ganache under-limits these multi-transfer calls and
  the transaction dies out-of-gas; revert checks on those calls therefore
  await the transaction receipt.
- Functional + access-control tests only — this is not a security audit.
