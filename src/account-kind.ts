// Copyright 2024 MoonPay Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { IWalletAccount, IWalletAccountReadOnly } from '@tetherto/wdk-wallet';

/** Any WDK wallet account the constructor accepts (writable, read-only, or absent). */
export type MaybeWalletAccount = IWalletAccount | IWalletAccountReadOnly | undefined;

/**
 * The concrete WDK wallet account types this module can submit deposits with.
 * Read-only accounts and `undefined` are not writable and map to `null`.
 */
export type AccountKind =
  | 'evm'
  | 'evm-4337'
  | 'tron'
  | 'tron-gasfree'
  | 'btc'
  | 'ton'
  | 'solana'
  | 'solana-gasless';

// Map each writable WDK wallet class name to its kind. We match by constructor
// name (walking the prototype chain) rather than `instanceof` so the module does
// not need to import — or depend on — the concrete wallet packages. Gasless
// behaviour (ERC-4337 sponsorship, Tron Gasfree, Solana Gasless) is a property of
// how the consumer constructed the account, applied automatically by its own
// transfer/sendTransaction — this map only needs the class name.
const CLASS_NAME_TO_KIND: Record<string, AccountKind> = {
  WalletAccountEvm: 'evm',
  WalletAccountEvmErc4337: 'evm-4337',
  WalletAccountTron: 'tron',
  WalletAccountTronGasfree: 'tron-gasfree',
  WalletAccountBtc: 'btc',
  WalletAccountTon: 'ton',
  WalletAccountSolana: 'solana',
  WalletAccountSolanaGasless: 'solana-gasless',
};

/**
 * Resolves a wallet account to its {@link AccountKind}, or `null` when the account
 * is absent, read-only, or an unrecognised type (i.e. cannot submit transactions).
 *
 * Walks the prototype chain so subclasses of a known wallet account still resolve.
 */
export function accountKind(account: object | null | undefined): AccountKind | null {
  if (!account || typeof account !== 'object') return null;
  let proto: object | null = account;
  while (proto && proto !== Object.prototype) {
    const name = proto.constructor?.name;
    if (name && name in CLASS_NAME_TO_KIND) return CLASS_NAME_TO_KIND[name];
    proto = Object.getPrototypeOf(proto);
  }
  return null;
}

/**
 * Type guard: true when the account is a writable concrete WDK wallet account (i.e.
 * {@link accountKind} recognises it), narrowing it to `IWalletAccount` so `swidge` can call
 * `sendTransaction`/`transfer`. All concrete WDK accounts implement `IWalletAccount`.
 */
export function isWritableAccount(account: object | null | undefined): account is IWalletAccount {
  return accountKind(account) !== null;
}
