// AMM DEX — executable test suite
// Compiles the factory, pair and mock tokens with solc 0.8.20, deploys them
// to a local Ganache chain, and exercises the full V2-style money paths:
// pair creation, first + proportional liquidity, fee-charged swaps with
// exact constant-product math, pro-rata removal, TWAP accumulation, and
// the access / invariant reverts.
// Run: npm install && npm test
const fs = require("fs");
const path = require("path");
const solc = require("solc");
const ganache = require("ganache");
const { ethers } = require("ethers");

const ROOT = path.join(__dirname, "..");
let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("  PASS", name); }
  else { failed++; console.log("  FAIL", name); }
}
async function expectRevert(name, promise) {
  try { await promise; check(name + " (reverts)", false); }
  catch { check(name + " (reverts)", true); }
}
// For calls sent with an explicit gas limit, estimation is skipped, so the
// revert only surfaces when the receipt is awaited — wait for it here.
async function expectRevertTx(name, sendPromise) {
  try { const tx = await sendPromise; await tx.wait(); check(name + " (reverts)", false); }
  catch { check(name + " (reverts)", true); }
}

function compile() {
  const files = ["AMMPair.sol", "AMMFactory.sol", "MockERC20.sol"];
  const sources = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(ROOT, "contracts", f), "utf8") };
  const input = { language: "Solidity", sources,
    settings: { outputSelection: { "*": { "*": ["abi", "evm.bytecode"] } } } };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter(e => e.severity === "error");
  if (errors.length) throw new Error(errors.map(e => e.formattedMessage).join("\n"));
  const artifacts = {};
  for (const f in out.contracts) for (const c in out.contracts[f])
    if (out.contracts[f][c].evm.bytecode.object) artifacts[c] = out.contracts[f][c];
  return artifacts;
}

async function main() {
  const art = compile();
  console.log("Compiled:", Object.keys(art).join(", "));
  const server = ganache.server({ logging: { quiet: true } });
  await server.listen(0);
  const port = server.address().port;
  // cacheTimeout -1: ethers otherwise serves stale results against an
  // instant-mining local chain, which breaks balance assertions.
  const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, undefined, { cacheTimeout: -1 });
  const [deployer, alice, bob] = await Promise.all([0, 1, 2].map(i => provider.getSigner(i)));
  const E = n => ethers.parseEther(String(n));
  const GAS = { gasLimit: 2000000 }; // explicit: Ganache/ethers estimation under-limits pair calls
  const ZERO = "0x0000000000000000000000000000000000000000";

  async function deploy(name, signer, args = []) {
    const f = new ethers.ContractFactory(art[name].abi, art[name].evm.bytecode.object, signer);
    const c = await f.deploy(...args); await c.waitForDeployment(); return c;
  }

  // --- Setup: two mock tokens, funded users ---
  const tokenA = await deploy("MockERC20", deployer, ["Token A", "TKA"]);
  const tokenB = await deploy("MockERC20", deployer, ["Token B", "TKB"]);
  for (const u of [alice, bob]) {
    await (await tokenA.mint(await u.getAddress(), E(100000))).wait();
    await (await tokenB.mint(await u.getAddress(), E(100000))).wait();
  }
  const factory = await deploy("AMMFactory", deployer);

  console.log("\nAMMFactory");
  await (await factory.createPair(await tokenA.getAddress(), await tokenB.getAddress())).wait();
  const pairAddr = await factory.getPair(await tokenA.getAddress(), await tokenB.getAddress());
  check("getPair(A,B) returns a pair", pairAddr !== ZERO);
  check("getPair(B,A) resolves to the same pair",
    (await factory.getPair(await tokenB.getAddress(), await tokenA.getAddress())) === pairAddr);
  check("allPairsLength is 1", (await factory.allPairsLength()) === 1n);
  await expectRevert("duplicate pair (reversed order)",
    factory.createPair(await tokenB.getAddress(), await tokenA.getAddress()));
  await expectRevert("identical-token pair",
    factory.createPair(await tokenA.getAddress(), await tokenA.getAddress()));

  const pair = new ethers.Contract(pairAddr, art.AMMPair.abi, deployer);
  // The factory sorts tokens; work in the pair's own token0/token1 order.
  const t0addr = await pair.token0();
  const token0 = t0addr.toLowerCase() === (await tokenA.getAddress()).toLowerCase() ? tokenA : tokenB;
  const token1 = token0 === tokenA ? tokenB : tokenA;
  check("pair token0/token1 are the two mock tokens",
    (await pair.token1()).toLowerCase() !== t0addr.toLowerCase());

  async function approveAll(user) {
    await (await token0.connect(user).approve(pairAddr, ethers.MaxUint256)).wait();
    await (await token1.connect(user).approve(pairAddr, ethers.MaxUint256)).wait();
  }
  await approveAll(alice);
  await approveAll(bob);

  console.log("\nAMMPair — first liquidity (1000 token0 / 4000 token1)");
  await (await pair.connect(alice).addLiquidity(E(1000), E(4000), GAS)).wait();
  // sqrt(1000 * 4000) = 2000 LP total; 1000 wei locked forever.
  check("alice LP = sqrt(1000*4000) - MINIMUM_LIQUIDITY",
    (await pair.balanceOf(await alice.getAddress())) === E(2000) - 1000n);
  check("MINIMUM_LIQUIDITY locked at zero address", (await pair.balanceOf(ZERO)) === 1000n);
  check("total LP supply = 2000", (await pair.totalSupply()) === E(2000));
  {
    const [r0, r1] = await pair.getReserves();
    check("reserves are 1000 / 4000", r0 === E(1000) && r1 === E(4000));
  }

  console.log("\nAMMPair — proportional second deposit (500 / 2000 by bob)");
  await (await pair.connect(bob).addLiquidity(E(500), E(2000), GAS)).wait();
  check("bob LP = 1000 (pro-rata)", (await pair.balanceOf(await bob.getAddress())) === E(1000));
  check("total LP supply = 3000", (await pair.totalSupply()) === E(3000));
  {
    const [r0, r1] = await pair.getReserves();
    check("reserves are 1500 / 6000", r0 === E(1500) && r1 === E(6000));
  }

  console.log("\nAMMPair — swap 100 token0 in (0.3% fee, exact math)");
  const amountIn = E(100);
  // Independent JS recomputation of the V2 formula.
  const expectedOut = (amountIn * 997n * E(6000)) / (E(1500) * 1000n + amountIn * 997n);
  check("getAmountOut matches independent formula",
    (await pair.getAmountOut(amountIn, E(1500), E(6000))) === expectedOut);
  await expectRevertTx("swap demanding 1 wei more than the curve pays",
    pair.connect(alice).swap(t0addr, amountIn, expectedOut + 1n, GAS));
  await expectRevertTx("swap of a token not in the pair",
    pair.connect(alice).swap(await deployer.getAddress(), amountIn, 0n, GAS));
  const kBefore = E(1500) * E(6000);
  const aliceT1Before = await token1.balanceOf(await alice.getAddress());
  await (await pair.connect(alice).swap(t0addr, amountIn, expectedOut, GAS)).wait();
  check("alice received exactly the formula output",
    (await token1.balanceOf(await alice.getAddress())) - aliceT1Before === expectedOut);
  {
    const [r0, r1] = await pair.getReserves();
    check("reserves after swap = 1600 / (6000 - out)", r0 === E(1600) && r1 === E(6000) - expectedOut);
    check("price moved: token0 now buys less token1 per unit",
      (await pair.getAmountOut(E(1), r0, r1)) < (await pair.getAmountOut(E(1), E(1500), E(6000))));
    check("K grew (fee retained in the pool)", r0 * r1 > kBefore);
  }

  console.log("\nAMMPair — TWAP accumulator");
  const cumBefore = await pair.price0CumulativeLast();
  await provider.send("evm_increaseTime", [3600]);
  await (await pair.connect(alice).swap(t0addr, E(10), 0n, GAS)).wait();
  check("price0CumulativeLast increased after time passed + interaction",
    (await pair.price0CumulativeLast()) > cumBefore);
  check("price1CumulativeLast increased too", (await pair.price1CumulativeLast()) > 0n);

  console.log("\nAMMPair — remove liquidity (bob burns all 1000 LP)");
  {
    const pairBal0 = await token0.balanceOf(pairAddr);
    const pairBal1 = await token1.balanceOf(pairAddr);
    const supply = await pair.totalSupply();
    const bobLp = await pair.balanceOf(await bob.getAddress());
    const exp0 = (bobLp * pairBal0) / supply;
    const exp1 = (bobLp * pairBal1) / supply;
    const bob0Before = await token0.balanceOf(await bob.getAddress());
    const bob1Before = await token1.balanceOf(await bob.getAddress());
    await (await pair.connect(bob).removeLiquidity(bobLp, GAS)).wait();
    check("bob got pro-rata token0", (await token0.balanceOf(await bob.getAddress())) - bob0Before === exp0);
    check("bob got pro-rata token1", (await token1.balanceOf(await bob.getAddress())) - bob1Before === exp1);
    check("bob LP fully burned", (await pair.balanceOf(await bob.getAddress())) === 0n);
    const [r0, r1] = await pair.getReserves();
    check("reserves match remaining pool balances",
      r0 === (await token0.balanceOf(pairAddr)) && r1 === (await token1.balanceOf(pairAddr)));
  }
  await expectRevertTx("remove zero liquidity", pair.connect(alice).removeLiquidity(0n, GAS));
  await expectRevertTx("add zero-amount liquidity", pair.connect(alice).addLiquidity(0n, E(1), GAS));

  await server.close();
  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
