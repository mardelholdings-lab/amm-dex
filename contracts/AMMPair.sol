// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title AMMPair
/// @notice Educational Uniswap V2-style constant-product pair (x * y = k),
///         self-contained in one file: the pair contract IS the LP token
///         (ERC-20). Supports add/remove liquidity, swaps with a 0.3% fee,
///         reserve tracking, getAmountOut pricing, and a simple TWAP price
///         accumulator (price0CumulativeLast / price1CumulativeLast).
/// @dev Simplified teaching model, NOT audited and NOT production-ready:
///      no flash swaps, no oracle hardening, liquidity is pulled directly
///      from the caller (no router / optimal-amount quoting).
contract AMMPair {
    // --- LP token (ERC-20) ---
    string public constant name = "AMM LP Token";
    string public constant symbol = "AMM-LP";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    // --- Pair state ---
    address public factory;
    address public token0;
    address public token1;

    uint256 private reserve0;
    uint256 private reserve1;
    uint32 public blockTimestampLast;

    /// @notice Cumulative price of token0 denominated in token1 (UQ112x112
    ///         fixed point), summed over seconds — the raw material for a
    ///         time-weighted average price (TWAP).
    uint256 public price0CumulativeLast;
    /// @notice Cumulative price of token1 denominated in token0 (UQ112x112).
    uint256 public price1CumulativeLast;

    /// @notice Permanently locked on the first mint, as in Uniswap V2 —
    ///         defends against the first-depositor inflation attack.
    uint256 public constant MINIMUM_LIQUIDITY = 1000;

    uint256 private unlocked = 1;

    event Mint(address indexed sender, uint256 amount0, uint256 amount1);
    event Burn(address indexed sender, uint256 amount0, uint256 amount1, address indexed to);
    event Swap(address indexed sender, address indexed tokenIn, uint256 amountIn, uint256 amountOut, address indexed to);
    event Sync(uint256 reserve0, uint256 reserve1);

    modifier lock() {
        require(unlocked == 1, "AMMPair: LOCKED");
        unlocked = 0;
        _;
        unlocked = 1;
    }

    constructor(address token0_, address token1_) {
        factory = msg.sender;
        token0 = token0_;
        token1 = token1_;
    }

    // --- ERC-20 plumbing for the LP token ---
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transferLp(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "AMMPair: insufficient allowance");
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _transferLp(from, to, amount);
        return true;
    }

    function _transferLp(address from, address to, uint256 amount) internal {
        require(to != address(0), "AMMPair: transfer to zero address");
        require(balanceOf[from] >= amount, "AMMPair: insufficient LP balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }

    function _mintLp(address to, uint256 amount) internal {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function _burnLp(address from, uint256 amount) internal {
        require(balanceOf[from] >= amount, "AMMPair: insufficient LP balance");
        balanceOf[from] -= amount;
        totalSupply -= amount;
        emit Transfer(from, address(0), amount);
    }

    // --- Views ---
    function getReserves() public view returns (uint256, uint256) {
        return (reserve0, reserve1);
    }

    /// @notice Output for a given input under the constant-product curve
    ///         with the 0.3% fee taken on the input.
    function getAmountOut(uint256 amountIn, uint256 reserveIn, uint256 reserveOut)
        public pure returns (uint256 amountOut)
    {
        require(amountIn > 0, "AMMPair: insufficient input amount");
        require(reserveIn > 0 && reserveOut > 0, "AMMPair: insufficient liquidity");
        uint256 amountInWithFee = amountIn * 997;
        uint256 numerator = amountInWithFee * reserveOut;
        uint256 denominator = reserveIn * 1000 + amountInWithFee;
        amountOut = numerator / denominator;
    }

    // --- Core actions ---
    /// @notice Deposit both tokens and mint LP tokens. Pulls exactly the
    ///         amounts given from the caller (approve the pair first).
    ///         First deposit mints sqrt(amount0 * amount1) minus the locked
    ///         MINIMUM_LIQUIDITY; later deposits mint pro-rata to reserves.
    function addLiquidity(uint256 amount0, uint256 amount1) external lock returns (uint256 liquidity) {
        require(amount0 > 0 && amount1 > 0, "AMMPair: zero amount");
        require(IERC20Minimal(token0).transferFrom(msg.sender, address(this), amount0), "AMMPair: transfer0 failed");
        require(IERC20Minimal(token1).transferFrom(msg.sender, address(this), amount1), "AMMPair: transfer1 failed");

        uint256 _totalSupply = totalSupply;
        if (_totalSupply == 0) {
            liquidity = _sqrt(amount0 * amount1) - MINIMUM_LIQUIDITY;
            require(liquidity > 0, "AMMPair: insufficient initial liquidity");
            _mintLp(address(0), MINIMUM_LIQUIDITY); // permanently locked
        } else {
            uint256 liquidity0 = (amount0 * _totalSupply) / reserve0;
            uint256 liquidity1 = (amount1 * _totalSupply) / reserve1;
            liquidity = liquidity0 < liquidity1 ? liquidity0 : liquidity1;
            require(liquidity > 0, "AMMPair: insufficient liquidity minted");
        }
        _mintLp(msg.sender, liquidity);

        _update(
            IERC20Minimal(token0).balanceOf(address(this)),
            IERC20Minimal(token1).balanceOf(address(this))
        );
        emit Mint(msg.sender, amount0, amount1);
    }

    /// @notice Burn LP tokens and withdraw the pro-rata share of both tokens.
    function removeLiquidity(uint256 liquidity)
        external lock returns (uint256 amount0, uint256 amount1)
    {
        require(liquidity > 0, "AMMPair: zero liquidity");
        uint256 balance0 = IERC20Minimal(token0).balanceOf(address(this));
        uint256 balance1 = IERC20Minimal(token1).balanceOf(address(this));
        uint256 _totalSupply = totalSupply;

        amount0 = (liquidity * balance0) / _totalSupply;
        amount1 = (liquidity * balance1) / _totalSupply;
        require(amount0 > 0 && amount1 > 0, "AMMPair: insufficient amounts out");

        _burnLp(msg.sender, liquidity);
        require(IERC20Minimal(token0).transfer(msg.sender, amount0), "AMMPair: transfer0 failed");
        require(IERC20Minimal(token1).transfer(msg.sender, amount1), "AMMPair: transfer1 failed");

        _update(
            IERC20Minimal(token0).balanceOf(address(this)),
            IERC20Minimal(token1).balanceOf(address(this))
        );
        emit Burn(msg.sender, amount0, amount1, msg.sender);
    }

    /// @notice Swap an exact input of one pool token for the other, enforcing
    ///         a minimum output. Pulls the input from the caller.
    function swap(address tokenIn, uint256 amountIn, uint256 amountOutMin)
        external lock returns (uint256 amountOut)
    {
        require(tokenIn == token0 || tokenIn == token1, "AMMPair: invalid token");
        bool isToken0 = tokenIn == token0;
        (uint256 reserveIn, uint256 reserveOut) = isToken0
            ? (reserve0, reserve1)
            : (reserve1, reserve0);

        amountOut = getAmountOut(amountIn, reserveIn, reserveOut);
        require(amountOut >= amountOutMin, "AMMPair: insufficient output amount");
        require(amountOut < reserveOut, "AMMPair: insufficient liquidity");

        address tokenOut = isToken0 ? token1 : token0;
        require(IERC20Minimal(tokenIn).transferFrom(msg.sender, address(this), amountIn), "AMMPair: transfer in failed");
        require(IERC20Minimal(tokenOut).transfer(msg.sender, amountOut), "AMMPair: transfer out failed");

        uint256 balance0 = IERC20Minimal(token0).balanceOf(address(this));
        uint256 balance1 = IERC20Minimal(token1).balanceOf(address(this));
        _checkInvariant(balance0, balance1, amountIn, isToken0);

        _update(balance0, balance1);
        emit Swap(msg.sender, tokenIn, amountIn, amountOut, msg.sender);
    }

    /// @dev Invariant check with the fee applied, V2-style: the adjusted
    ///      product of balances must not fall below the old reserve product.
    function _checkInvariant(uint256 balance0, uint256 balance1, uint256 amountIn, bool isToken0) internal view {
        uint256 balance0Adjusted = balance0 * 1000 - (isToken0 ? amountIn * 3 : 0);
        uint256 balance1Adjusted = balance1 * 1000 - (isToken0 ? 0 : amountIn * 3);
        require(
            balance0Adjusted * balance1Adjusted >= reserve0 * reserve1 * 1000 * 1000,
            "AMMPair: K invariant violated"
        );
    }

    // --- Internals ---
    /// @dev Updates reserves and, when time has passed with live reserves,
    ///      accumulates the spot price into the TWAP accumulators.
    function _update(uint256 balance0, uint256 balance1) internal {
        uint32 blockTimestamp = uint32(block.timestamp % 2 ** 32);
        uint32 timeElapsed = blockTimestamp - blockTimestampLast; // overflow intended, as in V2
        if (timeElapsed > 0 && reserve0 != 0 && reserve1 != 0) {
            // UQ112x112 fixed-point spot prices, accumulated per second.
            price0CumulativeLast += ((reserve1 << 112) / reserve0) * timeElapsed;
            price1CumulativeLast += ((reserve0 << 112) / reserve1) * timeElapsed;
        }
        reserve0 = balance0;
        reserve1 = balance1;
        blockTimestampLast = blockTimestamp;
        emit Sync(reserve0, reserve1);
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }
}
