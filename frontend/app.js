// AMM DEX demo front-end — ethers v6, MetaMask, testnet only.
const FACTORY_ABI = [
  "function getPair(address,address) view returns (address)",
  "function allPairsLength() view returns (uint256)"
];
const PAIR_ABI = [
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint256,uint256)",
  "function getAmountOut(uint256,uint256,uint256) pure returns (uint256)",
  "function addLiquidity(uint256,uint256) returns (uint256)",
  "function removeLiquidity(uint256) returns (uint256,uint256)",
  "function swap(address,uint256,uint256) returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)"
];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)"
];

let provider, signer, account;
let pairCtx = null; // { pair, pairAddr, token0, token1, t0, t1, dec0, dec1, sym0, sym1, reserve0, reserve1 }
const $ = (id) => document.getElementById(id);
const status = (m) => { $("status").textContent = m; };
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);

async function connect() {
  if (!window.ethereum) { status("MetaMask not detected. Install MetaMask to use this demo."); return; }
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  signer = await provider.getSigner();
  account = await signer.getAddress();
  $("account").textContent = "Connected: " + account;
  status("Wallet connected. Load a pair via the factory or paste a pair address, then refresh.");
  if (ethers.isAddress($("pairAddr").value.trim())) refresh();
}

async function loadViaFactory() {
  if (!signer) { status("Connect MetaMask first."); return; }
  const factoryAddr = $("factoryAddr").value.trim();
  const a = $("tokenAAddr").value.trim();
  const b = $("tokenBAddr").value.trim();
  if (!ethers.isAddress(factoryAddr) || !ethers.isAddress(a) || !ethers.isAddress(b)) {
    status("Enter a valid factory address and both token addresses."); return;
  }
  try {
    const factory = new ethers.Contract(factoryAddr, FACTORY_ABI, signer);
    const pair = await factory.getPair(a, b);
    if (pair === ethers.ZeroAddress) { status("No pair exists for those tokens in this factory yet."); return; }
    $("pairAddr").value = pair;
    status("Pair resolved via factory: " + pair);
    refresh();
  } catch (e) { status("Factory lookup failed: " + (e.shortMessage || e.message)); }
}

async function loadPair() {
  const pairAddr = $("pairAddr").value.trim();
  if (!ethers.isAddress(pairAddr)) { status("Enter a valid AMMPair address (or resolve one via the factory)."); return null; }
  const pair = new ethers.Contract(pairAddr, PAIR_ABI, signer);
  const token0 = await pair.token0();
  const token1 = await pair.token1();
  const t0 = new ethers.Contract(token0, ERC20_ABI, signer);
  const t1 = new ethers.Contract(token1, ERC20_ABI, signer);
  const [dec0, dec1, sym0, sym1, reserves] = await Promise.all([
    t0.decimals(), t1.decimals(),
    t0.symbol().catch(() => "TKN0"), t1.symbol().catch(() => "TKN1"),
    pair.getReserves()
  ]);
  pairCtx = { pair, pairAddr, token0, token1, t0, t1, dec0, dec1, sym0, sym1, reserve0: reserves[0], reserve1: reserves[1] };
  return pairCtx;
}

async function refresh() {
  if (!signer) { status("Connect MetaMask first."); return; }
  try {
    const c = await loadPair(); if (!c) return;
    const f0 = (v) => ethers.formatUnits(v, c.dec0) + " " + c.sym0;
    const f1 = (v) => ethers.formatUnits(v, c.dec1) + " " + c.sym1;
    $("pairShown").textContent = short(c.pairAddr);
    $("reserve0").textContent = f0(c.reserve0);
    $("reserve1").textContent = f1(c.reserve1);
    if (c.reserve0 > 0n && c.reserve1 > 0n) {
      const p = Number(ethers.formatUnits(c.reserve1, c.dec1)) / Number(ethers.formatUnits(c.reserve0, c.dec0));
      $("price").textContent = "1 " + c.sym0 + " ≈ " + p.toPrecision(6) + " " + c.sym1;
    } else { $("price").textContent = "— (no liquidity yet)"; }
    $("lpBal").textContent = ethers.formatUnits(await c.pair.balanceOf(account), 18) + " AMM-LP";
    $("bal0").textContent = f0(await c.t0.balanceOf(account));
    $("bal1").textContent = f1(await c.t1.balanceOf(account));
    status("Pool refreshed.");
    quote();
  } catch (e) { status("Refresh failed: " + (e.shortMessage || e.message)); }
}

async function quote() {
  if (!pairCtx) return;
  const c = pairCtx;
  const dir = $("swapDir").value;
  const decIn = dir === "0to1" ? c.dec0 : c.dec1;
  const decOut = dir === "0to1" ? c.dec1 : c.dec0;
  const symOut = dir === "0to1" ? c.sym1 : c.sym0;
  const raw = $("swapIn").value || "0";
  let amountIn;
  try { amountIn = ethers.parseUnits(raw, decIn); } catch { $("swapOut").textContent = "—"; return; }
  if (amountIn <= 0n || c.reserve0 === 0n || c.reserve1 === 0n) { $("swapOut").textContent = "—"; return; }
  try {
    const [rIn, rOut] = dir === "0to1" ? [c.reserve0, c.reserve1] : [c.reserve1, c.reserve0];
    const out = await c.pair.getAmountOut(amountIn, rIn, rOut);
    $("swapOut").textContent = ethers.formatUnits(out, decOut) + " " + symOut;
    return out;
  } catch { $("swapOut").textContent = "—"; }
}

async function ensureApprove(token, spender, amount, label) {
  const allowance = await token.allowance(account, spender);
  if (allowance < amount) {
    status("Approving " + label + " spend… confirm in MetaMask.");
    await (await token.approve(spender, amount)).wait();
  }
}

async function swap() {
  if (!signer) { status("Connect MetaMask first."); return; }
  try {
    const c = pairCtx || await loadPair(); if (!c) return;
    const dir = $("swapDir").value;
    const tokenIn = dir === "0to1" ? c.t0 : c.t1;
    const tokenInAddr = dir === "0to1" ? c.token0 : c.token1;
    const decIn = dir === "0to1" ? c.dec0 : c.dec1;
    const amountIn = ethers.parseUnits($("swapIn").value || "0", decIn);
    if (amountIn <= 0n) { status("Enter an amount to swap."); return; }
    const [rIn, rOut] = dir === "0to1" ? [c.reserve0, c.reserve1] : [c.reserve1, c.reserve0];
    const quoted = await c.pair.getAmountOut(amountIn, rIn, rOut);
    const minOut = (quoted * 99n) / 100n;
    await ensureApprove(tokenIn, c.pairAddr, amountIn, dir === "0to1" ? c.sym0 : c.sym1);
    status("Swapping… confirm in MetaMask.");
    await (await c.pair.swap(tokenInAddr, amountIn, minOut)).wait();
    status("Swap complete.");
    refresh();
  } catch (e) { status("Swap failed: " + (e.shortMessage || e.message)); }
}

async function addLiquidity() {
  if (!signer) { status("Connect MetaMask first."); return; }
  try {
    const c = pairCtx || await loadPair(); if (!c) return;
    const amount0 = ethers.parseUnits($("liq0").value || "0", c.dec0);
    const amount1 = ethers.parseUnits($("liq1").value || "0", c.dec1);
    if (amount0 <= 0n || amount1 <= 0n) { status("Enter amounts of BOTH tokens to add liquidity."); return; }
    await ensureApprove(c.t0, c.pairAddr, amount0, c.sym0);
    await ensureApprove(c.t1, c.pairAddr, amount1, c.sym1);
    status("Adding liquidity… confirm in MetaMask.");
    await (await c.pair.addLiquidity(amount0, amount1)).wait();
    status("Liquidity added — LP tokens minted to your wallet.");
    refresh();
  } catch (e) { status("Add liquidity failed: " + (e.shortMessage || e.message)); }
}

async function removeLiquidity() {
  if (!signer) { status("Connect MetaMask first."); return; }
  try {
    const c = pairCtx || await loadPair(); if (!c) return;
    const liquidity = ethers.parseUnits($("liqRemove").value || "0", 18);
    if (liquidity <= 0n) { status("Enter an LP amount to remove."); return; }
    status("Removing liquidity… confirm in MetaMask.");
    await (await c.pair.removeLiquidity(liquidity)).wait();
    status("Liquidity removed — both tokens returned to your wallet.");
    refresh();
  } catch (e) { status("Remove liquidity failed: " + (e.shortMessage || e.message)); }
}

$("connect").onclick = connect;
$("loadViaFactory").onclick = loadViaFactory;
$("refresh").onclick = refresh;
$("quote").onclick = quote;
$("swapIn").oninput = quote;
$("swapDir").onchange = quote;
$("swap").onclick = swap;
$("addLiq").onclick = addLiquidity;
$("removeLiq").onclick = removeLiquidity;
