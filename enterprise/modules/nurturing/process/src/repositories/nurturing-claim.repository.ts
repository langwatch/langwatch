// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** Remembers a key for the window in which a redelivery must not act twice. */
export interface NurturingClaimRepository {
  /** True the first time this key is seen inside the window, false after; null never lapses. */
  claim(key: string, ttlSeconds: number | null): Promise<boolean>;
  /** Holds a claim still held for a new window, from now; null never lapses. */
  confirm(key: string, ttlSeconds: number | null): Promise<void>;
  /** Whether the key is claimed now; writes nothing. */
  exists(key: string): Promise<boolean>;
  /** Forgets a claim whose work failed, so its redelivery acts. */
  release(key: string): Promise<void>;
}
