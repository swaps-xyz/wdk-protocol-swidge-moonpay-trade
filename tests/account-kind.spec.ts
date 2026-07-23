import { describe, expect, it } from 'vitest';
import { accountKind } from '../src/account-kind.js';

// Stub classes whose names match the concrete WDK wallet account classes. accountKind
// discriminates by constructor name, so these reproduce the real matching behaviour.
class WalletAccountEvm {}
class WalletAccountEvmErc4337 {}
class WalletAccountTron {}
class WalletAccountTronGasfree {}
class WalletAccountBtc {}
class WalletAccountTon {}
class WalletAccountSolana {}
class WalletAccountSolanaGasless {}
class WalletAccountReadOnlyEvm {}

describe('accountKind', () => {
  it.each([
    [WalletAccountEvm, 'evm'],
    [WalletAccountEvmErc4337, 'evm-4337'],
    [WalletAccountTron, 'tron'],
    [WalletAccountTronGasfree, 'tron-gasfree'],
    [WalletAccountBtc, 'btc'],
    [WalletAccountTon, 'ton'],
    [WalletAccountSolana, 'solana'],
    [WalletAccountSolanaGasless, 'solana-gasless'],
  ] as const)('maps %s to its kind', (Ctor, expected) => {
    expect(accountKind(new Ctor())).toBe(expected);
  });

  it('resolves subclasses via the prototype chain', () => {
    class MyEvmWallet extends WalletAccountEvm {}
    expect(accountKind(new MyEvmWallet())).toBe('evm');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['read-only account', new WalletAccountReadOnlyEvm()],
    ['plain object', { getAddress: () => '0x' }],
    ['unrecognised class', new (class SomethingElse {})()],
  ] as const)('returns null for %s (not writable)', (_, account) => {
    expect(accountKind(account)).toBeNull();
  });
});
