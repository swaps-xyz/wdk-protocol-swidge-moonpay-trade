import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccountRequiredError,
  FeeLimitExceededError,
  InvalidTokenIdError,
  MinAmountOutNotMetError,
  MissingChainError,
  DepositFailedError,
  InsufficientBalanceError,
  ProviderApiError,
  ProviderTimeoutError,
  UnauthorizedDepositAmountError,
  UnknownStatusError,
  UnsupportedDepositError,
} from '../src/errors.js';
import MoonPayTradeSwidgeProtocol from '../src/MoonPayTradeSwidgeProtocol.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const FROM_TOKEN = '1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'; // USDC on ETH
const FROM_TOKEN_ADDRESS = FROM_TOKEN.slice(FROM_TOKEN.indexOf(':') + 1); // bare address for transfer assertions
const TO_TOKEN = '10:0xdAC17F958D2ee523a2206206994597C13D831ec7'; // USDT on Optimism
const FROM_NATIVE = '1:0x0000000000000000000000000000000000000000'; // ETH

const CONFIG = { apiKey: 'test-key' };

// accountKind() discriminates by constructor name, so mock accounts must be instances of
// classes named exactly like the concrete WDK wallet accounts. A shared base supplies the
// vi.fn primitives; the named subclasses only set the class name (i.e. the kind).
class MockWritableAccount {
  getAddress = vi.fn().mockResolvedValue('0xSender');
  transfer = vi.fn().mockResolvedValue({ hash: '0xSourceTxHash', fee: 100n });
  sendTransaction = vi.fn().mockResolvedValue({ hash: '0xNativeTxHash', fee: 100n });
  quoteTransfer = vi.fn().mockResolvedValue({ fee: 50n });
  quoteSendTransaction = vi.fn().mockResolvedValue({ fee: 50n });
  getBalance = vi.fn().mockResolvedValue(10n ** 30n);
  getTokenBalance = vi.fn().mockResolvedValue(10n ** 30n);
}
class WalletAccountEvm extends MockWritableAccount {}
class WalletAccountEvmErc4337 extends MockWritableAccount {
  getUserOperationReceipt = vi
    .fn()
    .mockResolvedValue({ success: true, receipt: { transactionHash: '0xMinedTxHash' } });
}
class WalletAccountTronGasfree extends MockWritableAccount {}
class WalletAccountTon extends MockWritableAccount {}
class WalletAccountReadOnlyEvm {
  getAddress = vi.fn().mockResolvedValue('0xReader');
}

/** Full signing account (EVM) used by the shared swidge tests. */
const mockFullAccount = new WalletAccountEvm();

/** Read-only account — not a writable concrete kind, so swidge must reject it. */
const mockReadOnlyAccount = new WalletAccountReadOnlyEvm();

function makePayment(amount: string, address: string, chainId: number) {
  return { amount, address, chainId, symbol: 'T' };
}

// GET /api/getQuote response — amounts are bigint strings (serialised via bigintToStringSerializer)
const mockGetQuoteResponse = {
  amountIn: makePayment('1000000', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
  amountOut: makePayment('980000', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 10),
  amountOutMin: makePayment('975000', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 10),
  applicationFee: makePayment('3000', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
  protocolFee: makePayment('0', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
  bridgeFee: makePayment('500', '0x0000000000000000000000000000000000000000', 1),
  estimatedTxTime: 120,
  estimatedPriceImpact: 0.002,
  expiryUnix: 1800000000,
};

// GET /api/getTokenList?chainId=1 and chainId=10 — provides decimals for amount conversion
const mockTokenListResponse = {
  tokens: [
    {
      address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      decimals: 6,
      isNative: false,
      symbol: 'USDC',
    },
    {
      address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      decimals: 6,
      isNative: false,
      symbol: 'USDT',
    },
    {
      address: '0x0000000000000000000000000000000000000000',
      decimals: 18,
      isNative: true,
      symbol: 'ETH',
    },
  ],
};

// POST /api/postQuote response — amounts are DECIMAL strings (postQuote converts internally)
// 1000000 base units (6 decimals) = "1.0"; fees in same units.
const mockPostQuoteResponse = {
  quoteId: 'q-001',
  amount: '1.0', // 1 USDC = 1000000 base units
  amountTo: '0.98', // 0.98 USDT = 980000 base units
  applicationFee: '0.003', // = 3000 base units → 30 bps of input
  protocolFee: '0',
  bridgeFee: '0.0005', // = 500 base units → 5 bps of input
  expiryUnix: 1800000000,
};

const mockPostSwapResponse = {
  swapId: 'swap-xyz',
  depositAddress: '0xDepositAddress',
  protocolFee: '0',
  applicationFee: '0.003',
  bridgeFee: '0.0005',
  expiryUnix: 1800000000,
};

const mockPostSwapResponseWithMemo = {
  ...mockPostSwapResponse,
  depositAddressMemo: '123456',
};

const mockStatusResponse = { status: 'pending', srcTxHash: '0xabc', srcChainId: 1 };

// GET /api/getChainList — two chains used in discovery tests
const mockChainListResponse = [
  { chainId: 1, name: 'Ethereum', vmId: 'evm' },
  { chainId: 10, name: 'Optimism', vmId: 'evm' },
];

// GET /api/getTokenList (no filter) — all-chains format
const mockAllTokensResponse = {
  '1': {
    tokens: [
      {
        address: '0x0000000000000000000000000000000000000000',
        decimals: 18,
        isNative: true,
        symbol: 'ETH',
      },
      {
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        decimals: 6,
        isNative: false,
        symbol: 'USDC',
        name: 'USD Coin',
      },
    ],
  },
  '10': {
    tokens: [
      {
        address: '0x0000000000000000000000000000000000000000',
        decimals: 18,
        isNative: true,
        symbol: 'ETH',
      },
      {
        address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
        decimals: 6,
        isNative: false,
        symbol: 'USDT',
        name: 'Tether USD',
      },
    ],
  },
};

/**
 * Create a fetch mock keyed by URL path.
 * getTokenList is further distinguished by presence of the `chainId` query param:
 *   /api/getTokenList?chainId=<id> → '/api/getTokenList:chain'
 *   /api/getTokenList              → '/api/getTokenList:all'
 */
function mockFetch(responses: Record<string, unknown>) {
  return vi.fn().mockImplementation((url: string) => {
    const parsed = new URL(url);
    let key: string;
    if (parsed.pathname === '/api/getTokenList') {
      key = parsed.searchParams.has('chainId')
        ? '/api/getTokenList:chain'
        : '/api/getTokenList:all';
    } else {
      key = parsed.pathname;
    }
    const body = responses[key];
    if (!body) throw new Error(`Unexpected fetch to ${url}`);
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    });
  });
}

// ─── Setup ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    mockFetch({
      '/api/getQuote': mockGetQuoteResponse,
      '/api/getChainList': mockChainListResponse,
      '/api/getTokenList:chain': mockTokenListResponse,
      '/api/getTokenList:all': mockAllTokensResponse,
      '/api/postQuote': mockPostQuoteResponse,
      '/api/postSwap': mockPostSwapResponse,
      '/api/getStatus': mockStatusResponse,
    })
  );
});

afterEach(() => {
  // Caches are per-instance now; each test builds a fresh protocol, so there is nothing global to clear.
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ─── quoteSwidge ──────────────────────────────────────────────────────────────

describe('quoteSwidge', () => {
  it('returns a valid SwidgeQuote with non-empty fees', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const quote = await proto.quoteSwidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    expect(quote.fromTokenAmount).toStrictEqual(1000000n);
    expect(quote.toTokenAmount).toStrictEqual(980000n);
    expect(quote.toTokenAmountMin).toStrictEqual(975000n);
    expect(quote.fees.length).toBeGreaterThan(0);
    // No account bound → no deposit gas estimate.
    expect(quote.fees.some((f) => f.description === 'deposit submission gas')).toBe(false);
  });

  it('estimates and includes the deposit gas fee when an account is bound', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const quote = await proto.quoteSwidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    const gasFee = quote.fees.find((f) => f.description === 'deposit submission gas');
    expect(gasFee).toMatchObject({ type: 'network', amount: 50n, included: false });
    expect(mockFullAccount.quoteTransfer).toHaveBeenCalled();
  });

  it.each([
    ['undefined', undefined],
    ['read-only', mockReadOnlyAccount],
  ] as const)('does not throw with %s account (quote-only mode)', async (_, account) => {
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);
    await expect(
      proto.quoteSwidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1n })
    ).resolves.toBeDefined();
  });

  it('accepts plain addresses with fromChain/toChain (standard convention)', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.quoteSwidge({
      fromToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      toToken: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      fromChain: 1,
      toChain: 10,
      fromTokenAmount: 1000000n,
    });
    const url = new URL((fetch as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(url.searchParams.get('srcChainId')).toBe('1');
    expect(url.searchParams.get('dstChainId')).toBe('10');
    expect(url.searchParams.get('srcToken')).toBe('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
  });

  it('defaults toChain to the source chain for a plain-address same-chain swap', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.quoteSwidge({
      fromToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      toToken: '0x0000000000000000000000000000000000000000',
      fromChain: 8453,
      fromTokenAmount: 1000000n,
    });
    const url = new URL((fetch as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(url.searchParams.get('srcChainId')).toBe('8453');
    expect(url.searchParams.get('dstChainId')).toBe('8453');
  });

  it('passes x-api-key header', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.quoteSwidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1n });
    const [, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect((init as RequestInit).headers).toMatchObject({ 'x-api-key': 'test-key' });
  });

  it('throws InvalidTokenIdError for a malformed "<chainId>:<address>" fromToken', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(
      proto.quoteSwidge({ fromToken: 'bad:0xabc', toToken: TO_TOKEN, fromTokenAmount: 1n })
    ).rejects.toThrow(InvalidTokenIdError);
  });

  it('throws MissingChainError for a plain-address fromToken with no fromChain', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(
      proto.quoteSwidge({ fromToken: '0xUSDC', toToken: TO_TOKEN, fromTokenAmount: 1n })
    ).rejects.toThrow(MissingChainError);
  });

  it('throws ProviderApiError on non-2xx response', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 400, text: () => Promise.resolve('bad request') })
    );
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(
      proto.quoteSwidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1n })
    ).rejects.toThrow(ProviderApiError);
  });

  it('uses exact-amount-out direction when toTokenAmount is set', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.quoteSwidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, toTokenAmount: 980000n });
    const url = new URL((fetch as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(url.searchParams.get('swapDirection')).toBe('exact-amount-out');
  });
});

// ─── swidge ───────────────────────────────────────────────────────────────────

describe('swidge', () => {
  it('returns SwidgeResult with id and non-empty fees', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    expect(result.id).toBe('swap-xyz');
    expect(result.fees.length).toBeGreaterThan(0);
    expect(result.fromTokenAmount).toStrictEqual(1000000n); // "1.0" × 10^6
    expect(result.toTokenAmount).toStrictEqual(980000n); // "0.98" × 10^6
  });

  it('converts base-unit input to decimal string for postQuote', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });
    const postQuoteCall = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (call: unknown[]) => new URL(call[0] as string).pathname === '/api/postQuote'
    );
    const body = JSON.parse(postQuoteCall?.[1].body);
    expect(body.amount).toBe('1'); // 1000000 base units ÷ 10^6 = "1"
  });

  it('defaults recipient to senderAddress when not provided', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });
    const postQuoteCall = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (call: unknown[]) => new URL(call[0] as string).pathname === '/api/postQuote'
    );
    const body = JSON.parse(postQuoteCall?.[1].body);
    expect(body.receiverAddress).toBe('0xSender'); // account.getAddress()
  });

  it('does not include approval transaction (deposit model uses direct transfer)', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    expect(result.transactions?.some((t) => t.type === 'approval')).toBeFalsy();
  });

  it('includes source transaction', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    expect(result.transactions?.some((t) => t.type === 'source')).toBe(true);
  });

  it('broadcasts an ERC-20 source deposit via account.transfer (not sendTransaction)', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });
    expect(mockFullAccount.transfer).toHaveBeenCalledTimes(1);
    expect(mockFullAccount.transfer).toHaveBeenCalledWith({
      token: FROM_TOKEN_ADDRESS,
      recipient: '0xDepositAddress',
      amount: 1000000n, // "1.0" × 10^6
    });
    expect(mockFullAccount.sendTransaction).not.toHaveBeenCalled();
  });

  it('returns the on-chain source tx hash as result.hash and the source transaction hash', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    expect(result.hash).toBe('0xSourceTxHash');
    expect(result.transactions?.find((t) => t.type === 'source')?.hash).toBe('0xSourceTxHash');
    expect(result.id).toBe('swap-xyz'); // provider tracking id, distinct from the tx hash
  });

  it('broadcasts a native source deposit via sendTransaction (not transfer)', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_NATIVE,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000000000000000n,
    });
    expect(mockFullAccount.sendTransaction).toHaveBeenCalledTimes(1);
    expect(mockFullAccount.sendTransaction).toHaveBeenCalledWith({
      to: '0xDepositAddress',
      value: 1000000000000000000n,
    });
    expect(mockFullAccount.transfer).not.toHaveBeenCalled();
    expect(result.hash).toBe('0xNativeTxHash');
  });

  it('submits a native ERC-4337 deposit via sendTransaction with a single tx', async () => {
    const account = new WalletAccountEvmErc4337();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);
    await proto.swidge({
      fromToken: FROM_NATIVE,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000000000000000n,
    });
    // ERC-4337 accepts a single tx (wrapped in a one-call user operation); no array needed.
    expect(account.sendTransaction).toHaveBeenCalledWith({
      to: '0xDepositAddress',
      value: 1000000000000000000n,
    });
  });

  it('attaches the deposit memo to a native TON deposit via sendTransaction body', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': mockPostQuoteResponse,
        '/api/postSwap': mockPostSwapResponseWithMemo,
      })
    );
    const account = new WalletAccountTon();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);
    await proto.swidge({
      fromToken: FROM_NATIVE,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000000000000000n,
    });
    expect(account.sendTransaction).toHaveBeenCalledWith({
      to: '0xDepositAddress',
      value: 1000000000000000000n,
      body: '123456',
    });
  });

  it('submits a gasless (Tron Gasfree) token deposit via transfer — gasless applied by the account', async () => {
    const account = new WalletAccountTronGasfree();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);
    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });
    expect(account.transfer).toHaveBeenCalledWith({
      token: FROM_TOKEN_ADDRESS,
      recipient: '0xDepositAddress',
      amount: 1000000n,
    });
    expect(account.sendTransaction).not.toHaveBeenCalled();
  });

  it('throws UnsupportedDepositError and does not transfer when a deposit memo is required', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': mockPostQuoteResponse,
        '/api/postSwap': mockPostSwapResponseWithMemo,
      })
    );
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
    ).rejects.toThrow(UnsupportedDepositError);
    expect(mockFullAccount.transfer).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedDepositAmountError (and does not transfer) if the API inflates the exact-in amount', async () => {
    // postQuote echoes amount "2.0" (2,000,000) while the user authorised 1,000,000.
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': { ...mockPostQuoteResponse, amount: '2.0' },
        '/api/postSwap': mockPostSwapResponse,
      })
    );
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
    ).rejects.toThrow(UnauthorizedDepositAmountError);
    expect(mockFullAccount.transfer).not.toHaveBeenCalled();
    expect(mockFullAccount.sendTransaction).not.toHaveBeenCalled();
  });

  it('includes the deposit submission gas as a native-token network fee in the result', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    const gasFee = result.fees.find((f) => f.description === 'deposit submission gas');
    expect(gasFee).toMatchObject({
      type: 'network',
      amount: 100n,
      token: '0x0000000000000000000000000000000000000000',
      included: false,
    });
  });

  it('throws MinAmountOutNotMetError when the quote falls short of minAmountOut', async () => {
    // Quote amountTo "0.98" = 980000; slippage 0.5% => guaranteed 975100. minAmountOut 980000 > that.
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await expect(
      proto.swidge({
        fromToken: FROM_TOKEN,
        toToken: TO_TOKEN,
        fromTokenAmount: 1000000n,
        minAmountOut: 980000n,
      })
    ).rejects.toThrow(MinAmountOutNotMetError);
    expect(mockFullAccount.transfer).not.toHaveBeenCalled();
  });

  it('allows the swap when minAmountOut is met', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await expect(
      proto.swidge({
        fromToken: FROM_TOKEN,
        toToken: TO_TOKEN,
        fromTokenAmount: 1000000n,
        minAmountOut: 970000n, // below the 975100 guaranteed floor
      })
    ).resolves.toBeDefined();
  });

  it('throws AccountRequiredError with no account', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1n })
    ).rejects.toThrow(AccountRequiredError);
  });

  it('throws AccountRequiredError with read-only account', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockReadOnlyAccount as never, CONFIG);
    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1n })
    ).rejects.toThrow(AccountRequiredError);
  });

  it('throws FeeLimitExceededError when protocol fee guard is exceeded', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    // applicationFee = "0.003" = 3000/1000000 = 30 bps; set limit to 10 bps
    await expect(
      proto.swidge(
        { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
        { maxProtocolFeeBps: 10 }
      )
    ).rejects.toThrow(FeeLimitExceededError);
  });

  it('throws FeeLimitExceededError when network fee guard is exceeded', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    // bridgeFee = "0.0005" = 500/1000000 = 5 bps; set limit to 1 bps
    await expect(
      proto.swidge(
        { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
        { maxNetworkFeeBps: 1 }
      )
    ).rejects.toThrow(FeeLimitExceededError);
  });

  it('per-call config overrides constructor fee guard', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, {
      ...CONFIG,
      maxProtocolFeeBps: 1,
    });
    await expect(
      proto.swidge(
        { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
        { maxProtocolFeeBps: 100 } // 100 bps overrides constructor's 1 bps
      )
    ).resolves.toBeDefined();
  });

  it('forwards recipient and refundAddress to postSwap', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
      recipient: '0xRecipient',
      refundAddress: '0xRefund',
    });
    const postSwapCall = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (call: unknown[]) => new URL(call[0] as string).pathname === '/api/postSwap'
    );
    const body = JSON.parse(postSwapCall?.[1].body);
    expect(body.receiverAddress).toBe('0xRecipient');
    expect(body.refundAddress).toBe('0xRefund');
  });

  it('sends slippage to postSwap in basis points while postQuote keeps the fraction', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
      slippage: 0.01,
    });
    const bodyOf = (path: string) => {
      const call = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => new URL(c[0] as string).pathname === path
      );
      return JSON.parse(call?.[1].body);
    };
    expect(bodyOf('/api/postQuote').slippage).toBe(0.01);
    expect(bodyOf('/api/postSwap').slippage).toBe(100);
  });

  it('defaults postSwap slippage to 50 bps', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });
    const call = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => new URL(c[0] as string).pathname === '/api/postSwap'
    );
    expect(JSON.parse(call?.[1].body).slippage).toBe(50);
  });

  it('reports the fees postSwap returns, not the postQuote ones', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': mockPostQuoteResponse, // bridgeFee 0.0005
        '/api/postSwap': { ...mockPostSwapResponse, bridgeFee: '0.0007' },
      })
    );
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000n,
    });
    const bridgeFee = result.fees.find((f) => f.type === 'network' && f.token === FROM_TOKEN_ADDRESS);
    expect(bridgeFee?.amount).toStrictEqual(700n);
  });

  it('enforces the fee guards on the postSwap fees before submitting the deposit', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': { ...mockPostQuoteResponse, bridgeFee: '0' }, // quote shows no network fee
        '/api/postSwap': { ...mockPostSwapResponse, bridgeFee: '0.0007' }, // 7 bps once re-priced
      })
    );
    const account = new WalletAccountEvm();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      maxNetworkFeeBps: 5,
    });

    const err = await proto
      .swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(FeeLimitExceededError);
    expect((err as FeeLimitExceededError).feeType).toBe('network');
    expect((err as FeeLimitExceededError).actualBps).toBe(7n);
    expect(account.transfer).not.toHaveBeenCalled();
  });

  it('enforces the protocol fee guard on the postSwap fees too', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': mockPostQuoteResponse, // applicationFee 30 bps
        '/api/postSwap': { ...mockPostSwapResponse, applicationFee: '0.01' }, // 100 bps once re-priced
      })
    );
    const account = new WalletAccountEvm();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await expect(
      proto.swidge(
        { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
        { maxProtocolFeeBps: 50 }
      )
    ).rejects.toBeInstanceOf(FeeLimitExceededError);
    expect(account.transfer).not.toHaveBeenCalled();
  });

  it('rejects a malformed postSwap fee before submitting the deposit', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        '/api/getTokenList:chain': mockTokenListResponse,
        '/api/postQuote': mockPostQuoteResponse,
        '/api/postSwap': { ...mockPostSwapResponse, bridgeFee: 'oops' },
      })
    );
    const account = new WalletAccountEvm();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);
    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
    ).rejects.toThrow('Invalid decimal amount');
    expect(account.transfer).not.toHaveBeenCalled();
  });

  it('falls back to the chain standard decimals for a token missing from the token list', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    // Tron standard is 6 decimals: 1_500_000 base units = "1.5"
    await proto.swidge({
      fromToken: '728126428:TUnlistedTronToken',
      toToken: TO_TOKEN,
      fromTokenAmount: 1_500_000n,
    });
    // EVM standard is 18 decimals: 1.5e18 base units = "1.5"
    await proto.swidge({
      fromToken: '1:0x00000000000000000000000000000000000000aa',
      toToken: TO_TOKEN,
      fromTokenAmount: 1_500_000_000_000_000_000n,
    });
    const amounts = (fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c: unknown[]) => new URL(c[0] as string).pathname === '/api/postQuote')
      .map((c: unknown[]) => JSON.parse((c[1] as { body: string }).body).amount);
    expect(amounts).toStrictEqual(['1.5', '1.5']);
  });

  it('fetches token decimals from getTokenList for amount conversion', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });
    const tokenListCalls = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call: unknown[]) => new URL(call[0] as string).pathname === '/api/getTokenList'
    );
    expect(tokenListCalls.length).toBeGreaterThanOrEqual(1);
  });

  it('uses same native token path for both ERC-20 and native input', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    // ETH (18 decimals) — 1 ETH = 1000000000000000000 base units = "1" decimal
    await proto.swidge({
      fromToken: FROM_NATIVE,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000000000000000n,
    });
    const postQuoteCall = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (call: unknown[]) => new URL(call[0] as string).pathname === '/api/postQuote'
    );
    const body = JSON.parse(postQuoteCall?.[1].body);
    expect(body.amount).toBe('1'); // 10^18 base units ÷ 10^18 = "1"
  });
});

// ─── request timeout ──────────────────────────────────────────────────────────

describe('request timeout', () => {
  it('aborts a hung request with ProviderTimeoutError after timeoutMs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })
      )
    );
    const proto = new MoonPayTradeSwidgeProtocol(undefined, { ...CONFIG, timeoutMs: 20 });
    const err = await proto.getSwidgeStatus('swap-xyz').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderTimeoutError);
    expect((err as ProviderTimeoutError).timeoutMs).toBe(20);
  });

  it('sends an abort signal by default and none when timeoutMs is 0', async () => {
    const withTimeout = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await withTimeout.getSwidgeStatus('swap-xyz');
    const noTimeout = new MoonPayTradeSwidgeProtocol(undefined, { ...CONFIG, timeoutMs: 0 });
    await noTimeout.getSwidgeStatus('swap-xyz');
    const [first, second] = (fetch as ReturnType<typeof vi.fn>).mock.calls;
    // The signal is always present; with timeoutMs 0 it just never fires.
    expect(first[1].signal).toBeInstanceOf(AbortSignal);
    expect(second[1].signal.aborted).toBe(false);
  });
});

// ─── baseUrl ──────────────────────────────────────────────────────────────────

describe('baseUrl', () => {
  it.each([
    ['without a trailing slash', 'https://proxy.example/moonpay_trade'],
    ['with a trailing slash', 'https://proxy.example/moonpay_trade/'],
  ])('keeps the base URL path on GET requests %s', async (_, baseUrl) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(mockStatusResponse) })
    );
    const proto = new MoonPayTradeSwidgeProtocol(undefined, { ...CONFIG, baseUrl });
    await proto.getSwidgeStatus('swap-xyz');
    const [url] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(new URL(url).pathname).toBe('/moonpay_trade/api/getStatus');
  });
});

// ─── ProviderApiError code ────────────────────────────────────────────────────

describe('ProviderApiError code', () => {
  const failingFetch = (status: number, body: string) =>
    vi.fn().mockResolvedValue({
      ok: false,
      status,
      text: () => Promise.resolve(body),
      json: () => Promise.reject(new Error('not json')),
    });

  it('exposes the box-api error code and puts it in the message', async () => {
    const body = JSON.stringify({
      success: false,
      error: { code: 'NO_AVAILABLE_ROUTE', message: 'No route available' },
    });
    vi.stubGlobal('fetch', failingFetch(400, body));
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);

    const err = await proto.getSwidgeStatus('swap-xyz').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ProviderApiError);
    expect((err as ProviderApiError).code).toBe('NO_AVAILABLE_ROUTE');
    expect((err as ProviderApiError).status).toBe(400);
    expect((err as ProviderApiError).message).toBe(
      'SwapsXYZ /api/getStatus failed [400] NO_AVAILABLE_ROUTE'
    );
  });

  it.each([
    ['a non-JSON body', 'Bad Gateway'],
    ['a body without an error', JSON.stringify({ ok: false })],
    ['a lowercase code', JSON.stringify({ error: { code: 'no_route' } })],
    ['a non-string code', JSON.stringify({ error: { code: 400 } })],
    ['an over-long code', JSON.stringify({ error: { code: 'A'.repeat(65) } })],
    ['a code with unsafe characters', JSON.stringify({ error: { code: 'X\nINJECT' } })],
  ])('has no code and a plain message for %s', (_label, body) => {
    const err = new ProviderApiError('/api/postSwap', 502, body);
    expect(err.code).toBeUndefined();
    expect(err.message).toBe('SwapsXYZ /api/postSwap failed [502]');
  });

  it('still keeps the truncated body in responseBody only', () => {
    const body = JSON.stringify({ error: { code: 'RATE_LIMIT_EXCEEDED', message: 'x'.repeat(600) } });
    const err = new ProviderApiError('/api/postQuote', 429, body);
    expect(err.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(err.responseBody).toHaveLength(500);
    expect(err.message).not.toContain('xxxx');
  });
});

// ─── balance check ────────────────────────────────────────────────────────────

describe('swidge balance check', () => {
  const calledPaths = () =>
    (fetch as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => new URL(c[0] as string).pathname);

  it('throws InsufficientBalanceError before creating the swap when a token balance is too low', async () => {
    const account = new WalletAccountEvm();
    account.getTokenBalance.mockResolvedValue(999_999n);
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const err = await proto
      .swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(InsufficientBalanceError);
    expect((err as InsufficientBalanceError).required).toBe(1000000n);
    expect((err as InsufficientBalanceError).available).toBe(999_999n);
    expect(account.getTokenBalance).toHaveBeenCalledWith(FROM_TOKEN_ADDRESS);
    expect(calledPaths()).not.toContain('/api/postSwap');
    expect(account.transfer).not.toHaveBeenCalled();
  });

  it('checks the native balance for a native source', async () => {
    const account = new WalletAccountEvm();
    account.getBalance.mockResolvedValue(1n);
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await expect(
      proto.swidge({
        fromToken: FROM_NATIVE,
        toToken: TO_TOKEN,
        fromTokenAmount: 1000000000000000000n,
      })
    ).rejects.toBeInstanceOf(InsufficientBalanceError);
    expect(account.getTokenBalance).not.toHaveBeenCalled();
    expect(calledPaths()).not.toContain('/api/postSwap');
  });

  it('proceeds when the balance exactly covers the amount', async () => {
    const account = new WalletAccountEvm();
    account.getTokenBalance.mockResolvedValue(1000000n);
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
    ).resolves.toBeDefined();
    expect(account.transfer).toHaveBeenCalledTimes(1);
  });

  it('skips the check, with a warning, when the balance cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const account = new WalletAccountEvm();
    account.getTokenBalance.mockRejectedValue(new Error('rpc down'));
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await expect(
      proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n })
    ).resolves.toBeDefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ─── accountConfig ────────────────────────────────────────────────────────────

describe('accountConfig', () => {
  const accountConfig = { paymasterToken: { address: '0xPaymasterToken' } };

  it('forwards accountConfig to transfer for a token deposit', async () => {
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt.mockResolvedValue(null);
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      userOperationTimeoutMs: 0,
    });

    await proto.swidge(
      { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
      { accountConfig }
    );

    expect(account.transfer).toHaveBeenCalledWith(
      { token: FROM_TOKEN_ADDRESS, recipient: '0xDepositAddress', amount: 1000000n },
      accountConfig
    );
  });

  it('forwards accountConfig to sendTransaction for a native deposit', async () => {
    const account = new WalletAccountEvmErc4337();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      userOperationTimeoutMs: 0,
    });

    await proto.swidge(
      { fromToken: FROM_NATIVE, toToken: TO_TOKEN, fromTokenAmount: 1000000000000000000n },
      { accountConfig }
    );

    expect(account.sendTransaction).toHaveBeenCalledWith(
      { to: '0xDepositAddress', value: 1000000000000000000n },
      accountConfig
    );
  });

  it('calls the account with the original arguments when no accountConfig is given', async () => {
    const account = new WalletAccountEvm();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });

    expect(account.transfer.mock.calls[0]).toHaveLength(1);
  });

  it('does not mix accountConfig with the fee guards', async () => {
    const account = new WalletAccountEvm();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await expect(
      proto.swidge(
        { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
        { maxProtocolFeeBps: 1, accountConfig }
      )
    ).rejects.toBeInstanceOf(FeeLimitExceededError);
  });

  it('quotes the deposit gas with accountConfig and labels the fee with the paymaster token', async () => {
    const account = new WalletAccountEvmErc4337();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const quote = await proto.quoteSwidge(
      { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
      { accountConfig }
    );

    expect(account.quoteTransfer).toHaveBeenCalledWith(expect.anything(), accountConfig);
    const gas = quote.fees.find((f) => f.description === 'deposit submission gas');
    expect(gas).toStrictEqual(
      expect.objectContaining({ amount: 50n, token: '0xPaymasterToken', included: false })
    );
  });

  it('labels the gas fee native when sponsored or native coins are selected', async () => {
    const account = new WalletAccountEvmErc4337();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const quote = await proto.quoteSwidge(
      { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
      { accountConfig: { ...accountConfig, useNativeCoins: true } }
    );

    const gas = quote.fees.find((f) => f.description === 'deposit submission gas');
    expect(gas?.token).toBe('0x0000000000000000000000000000000000000000');
  });

  it('puts the paymaster token on the swidge result gas fee', async () => {
    const account = new WalletAccountEvmErc4337();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      userOperationTimeoutMs: 0,
    });

    const result = await proto.swidge(
      { fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n },
      { accountConfig }
    );

    expect(result.fees.find((f) => f.description === 'deposit submission gas')?.token).toBe(
      '0xPaymasterToken'
    );
  });
});

// ─── ERC-4337 transaction hash ────────────────────────────────────────────────

describe('ERC-4337 transaction hash', () => {
  const USER_OP_HASH = '0xNativeTxHash'; // what the mock account's sendTransaction returns
  const TOKEN_USER_OP_HASH = '0xSourceTxHash'; // what the mock account's transfer returns
  const mined = (success: boolean) => ({ success, receipt: { transactionHash: '0xRealTxHash' } });
  const swidgeToken = (proto: MoonPayTradeSwidgeProtocol) =>
    proto.swidge({ fromToken: FROM_TOKEN, toToken: TO_TOKEN, fromTokenAmount: 1000000n });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the mined transaction hash instead of the user-operation hash', async () => {
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt.mockResolvedValue(mined(true));
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const result = await swidgeToken(proto);

    expect(account.getUserOperationReceipt).toHaveBeenCalledWith(TOKEN_USER_OP_HASH);
    expect(result.hash).toBe('0xRealTxHash');
    expect(result.transactions?.[0]?.hash).toBe('0xRealTxHash');
    expect(result.id).toBe('swap-xyz');
  });

  it('polls until the user operation is mined', async () => {
    vi.useFakeTimers();
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(mined(true));
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const pending = swidgeToken(proto);
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;

    expect(account.getUserOperationReceipt).toHaveBeenCalledTimes(3);
    expect(result.hash).toBe('0xRealTxHash');
  });

  it('falls back to the user-operation hash, with a warning, when it is not mined in time', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt.mockResolvedValue(null);
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      userOperationTimeoutMs: 4000,
    });

    const pending = swidgeToken(proto);
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await pending;

    expect(result.hash).toBe(TOKEN_USER_OP_HASH);
    expect(result.id).toBe('swap-xyz');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('keeps polling through receipt lookup errors and still falls back', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt.mockRejectedValue(new Error('bundler down'));
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      userOperationTimeoutMs: 3000,
    });

    const pending = swidgeToken(proto);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ hash: TOKEN_USER_OP_HASH });
    warn.mockRestore();
  });

  it('throws DepositFailedError with the swap id when the user operation reverted', async () => {
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt.mockResolvedValue(mined(false));
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const err = await swidgeToken(proto).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DepositFailedError);
    expect((err as DepositFailedError).swapId).toBe('swap-xyz');
    expect((err as DepositFailedError).userOpHash).toBe(TOKEN_USER_OP_HASH);
    expect((err as DepositFailedError).transactionHash).toBe('0xRealTxHash');
  });

  it('does not wait when userOperationTimeoutMs is 0', async () => {
    const account = new WalletAccountEvmErc4337();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, {
      ...CONFIG,
      userOperationTimeoutMs: 0,
    });

    const result = await swidgeToken(proto);

    expect(account.getUserOperationReceipt).not.toHaveBeenCalled();
    expect(result.hash).toBe(TOKEN_USER_OP_HASH);
  });

  it('returns the user-operation hash when the account has no getUserOperationReceipt', async () => {
    const account = new WalletAccountEvmErc4337() as Partial<WalletAccountEvmErc4337>;
    delete account.getUserOperationReceipt;
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    await expect(swidgeToken(proto)).resolves.toMatchObject({ hash: TOKEN_USER_OP_HASH });
  });

  it('works for a native deposit too', async () => {
    const account = new WalletAccountEvmErc4337();
    account.getUserOperationReceipt.mockResolvedValue(mined(true));
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const result = await proto.swidge({
      fromToken: FROM_NATIVE,
      toToken: TO_TOKEN,
      fromTokenAmount: 1000000000000000000n,
    });

    expect(account.getUserOperationReceipt).toHaveBeenCalledWith(USER_OP_HASH);
    expect(result.hash).toBe('0xRealTxHash');
  });

  it('never queries receipts for other account kinds', async () => {
    const account = new WalletAccountEvm();
    const proto = new MoonPayTradeSwidgeProtocol(account as never, CONFIG);

    const result = await swidgeToken(proto);

    expect(result.hash).toBe(TOKEN_USER_OP_HASH);
  });
});

// ─── getSwidgeStatus ──────────────────────────────────────────────────────────

describe('getSwidgeStatus', () => {
  it('returns pending status', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const result = await proto.getSwidgeStatus('swap-xyz');
    expect(result.status).toBe('pending');
  });

  it('passes txId as query param', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.getSwidgeStatus('swap-xyz');
    const url = new URL((fetch as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(url.searchParams.get('txId')).toBe('swap-xyz');
  });

  it('includes source transaction hash when present', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const result = await proto.getSwidgeStatus('swap-xyz');
    expect(result.transactions?.find((t) => t.type === 'source')?.hash).toBe('0xabc');
  });

  it('throws UnknownStatusError for unrecognised status', async () => {
    vi.stubGlobal('fetch', mockFetch({ '/api/getStatus': { status: 'mystery' } }));
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(proto.getSwidgeStatus('swap-xyz')).rejects.toThrow(UnknownStatusError);
  });
});

// ─── getSupportedChains ───────────────────────────────────────────────────────

describe('getSupportedChains', () => {
  it('returns WDK-shaped chain entries with nativeToken from box-common', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const chains = await proto.getSupportedChains();
    expect(chains.length).toBe(2);
    // getNativeTokenInfo(1) is deterministic static data → 'ETH'
    expect(chains.find((c) => c.id === 1)).toMatchObject({
      name: 'Ethereum',
      type: 'evm',
      nativeToken: 'ETH',
    });
  });

  it('caches results — only one getChainList request per instance', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.getSupportedChains();
    await proto.getSupportedChains();
    const chainListCalls = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call: unknown[]) => new URL(call[0] as string).pathname === '/api/getChainList'
    );
    expect(chainListCalls.length).toBe(1);
  });

  it('throws ProviderApiError if endpoint fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, text: () => Promise.resolve('') })
    );
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(proto.getSupportedChains()).rejects.toThrow(ProviderApiError);
  });
});

// ─── getSupportedTokens ───────────────────────────────────────────────────────

describe('getSupportedTokens', () => {
  it('returns all tokens from all chains when no options given', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const tokens = await proto.getSupportedTokens();
    // mockAllTokensResponse has 2 chains × 2 tokens each = 4
    expect(tokens.length).toBe(4);
    // tokens from both chains are present
    expect(tokens.some((t) => t.chain === 1)).toBe(true);
    expect(tokens.some((t) => t.chain === 10)).toBe(true);
    // each entry has the required WDK fields
    expect(tokens[0]).toMatchObject({
      token: expect.stringMatching(/^\d+:0x/),
      chain: expect.any(Number),
      symbol: expect.any(String),
      decimals: expect.any(Number),
    });
  });

  it('token identifier uses chainId:address format', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const tokens = await proto.getSupportedTokens();
    const usdc = tokens.find((t) => t.symbol === 'USDC');
    expect(usdc?.token).toBe('1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    expect(usdc?.chain).toBe(1);
    expect(usdc?.decimals).toBe(6);
  });

  it('filters by fromChain when provided', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const tokens = await proto.getSupportedTokens({ fromChain: 1 });
    // mockTokenListResponse has 3 tokens for chainId=1
    expect(tokens.length).toBe(3);
    expect(tokens.every((t) => t.chain === 1)).toBe(true);
  });

  it('passes chainId query param when fromChain is provided', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.getSupportedTokens({ fromChain: 1 });
    const call = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => new URL(c[0] as string).pathname === '/api/getTokenList'
    );
    expect(new URL(call?.[0] as string).searchParams.get('chainId')).toBe('1');
  });

  it('caches per-chain results from fromChain fetch', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await proto.getSupportedTokens({ fromChain: 1 });
    await proto.getSupportedTokens({ fromChain: 1 });
    const tokenListCalls = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c: unknown[]) => new URL(c[0] as string).pathname === '/api/getTokenList'
    );
    expect(tokenListCalls.length).toBe(1);
  });

  it('throws ProviderApiError on API error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, text: () => Promise.resolve('') })
    );
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    await expect(proto.getSupportedTokens()).rejects.toThrow(ProviderApiError);
  });
});

// ─── Legacy delegation paths ──────────────────────────────────────────────────

describe('swap (legacy delegation)', () => {
  it('delegates to swidge and returns hash = result.id', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.swap({
      tokenIn: FROM_TOKEN,
      tokenOut: TO_TOKEN,
      tokenInAmount: 1000000n,
    });
    expect(result.hash).toBe('swap-xyz');
    expect(result.tokenInAmount).toStrictEqual(1000000n);
  });
});

describe('quoteSwap (legacy delegation)', () => {
  it('delegates to quoteSwidge and returns fee + amounts', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const result = await proto.quoteSwap({
      tokenIn: FROM_TOKEN,
      tokenOut: TO_TOKEN,
      tokenInAmount: 1000000n,
    });
    // fee = sum of all fees from mock: protocol(3000) + network(500)
    expect(result.tokenInAmount).toStrictEqual(1000000n);
    expect(result.fee).toStrictEqual(3500n);
  });
});

describe('bridge (legacy delegation)', () => {
  it('delegates to swidge and returns hash + fees', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(mockFullAccount as never, CONFIG);
    const result = await proto.bridge({
      token: FROM_TOKEN,
      targetChain: '10',
      amount: 1000000n,
      recipient: '0xRecipient',
    });
    // fee = sum of network fees: provider bridgeFee (500n) + deposit submission gas (mock 100n) = 600n.
    // bridgeFee = protocol fees (applicationFee mock = 3000n).
    expect(result.hash).toBe('swap-xyz');
    expect(result.fee).toStrictEqual(600n);
    expect(result.bridgeFee).toStrictEqual(3000n);
  });
});

describe('quoteBridge (legacy delegation)', () => {
  it('delegates to quoteSwidge and returns fees', async () => {
    const proto = new MoonPayTradeSwidgeProtocol(undefined, CONFIG);
    const result = await proto.quoteBridge({
      token: FROM_TOKEN,
      targetChain: '10',
      amount: 1000000n,
      recipient: '0xRecipient',
    });
    // fee = network fees (500n), bridgeFee = protocol fees (3000n)
    expect(result.fee).toStrictEqual(500n);
    expect(result.bridgeFee).toStrictEqual(3000n);
  });
});
