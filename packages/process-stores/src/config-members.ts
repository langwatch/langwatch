/**
 * The four members with no client behind them: they are built from a config
 * value and open nothing, so nothing here has a close.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import type { Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { Clock, ProcessEncryption, SecretResolver, Telemetry } from "./members.ts";

/** The wall clock. A test swaps this member rather than the code that reads it. */
export function systemClock(): Clock {
  return { now: () => nowInstant() };
}

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const INITIALISATION_VECTOR_BYTES = 12;
const AUTHENTICATION_TAG_BYTES = 16;
const KEY_BYTES = 32;

/** HKDF-SHA256 (RFC 5869) from the process key, with `purpose` as the info label. */
function derivedKey({ key, purpose }: { key: Uint8Array; purpose: string }): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", key, new Uint8Array(0), purpose, KEY_BYTES));
}

type SealedParts = Readonly<{ iv: Buffer; tag: Buffer; body: Buffer }>;

/** main's `ivhex:cipherhex:taghex`, and the base64url `iv.tag.body` this branch once wrote. */
function sealedParts(sealed: string): SealedParts {
  const hex = sealed.includes(":");
  const parts = sealed.split(hex ? ":" : ".");
  const [iv, body, tag] = hex ? parts : [parts[0], parts[2], parts[1]];
  if (parts.length !== 3 || !iv || !tag || body === void 0) {
    throw new MalformedSealedValueError(
      "An encrypted value reads as <iv>:<ciphertext>:<tag> in hex.",
    );
  }
  const encoding = hex ? "hex" : "base64url";
  return {
    iv: canonicalPart(iv, encoding),
    tag: canonicalPart(tag, encoding),
    body: canonicalPart(body, encoding),
  };
}

const HEX_BYTES = /^(?:[0-9a-f]{2})*$/i;

/** Buffer.from drops a stray character, so only the exact encoding counts as unaltered. */
function canonicalPart(part: string, encoding: "hex" | "base64url"): Buffer {
  const bytes = Buffer.from(part, encoding);
  const canonical = encoding === "hex" ? HEX_BYTES.test(part) : bytes.toString(encoding) === part;
  if (!canonical) {
    throw new MalformedSealedValueError(
      `An encrypted value carries a part that is not ${encoding}.`,
    );
  }
  return bytes;
}

const SEALED_UNDER_ANOTHER_KEY_NAME = "SealedUnderAnotherKeyError";

/** The one refusal a wrong key causes: the value is well formed but fails authentication. */
export class SealedUnderAnotherKeyError extends Error {
  override readonly name = SEALED_UNDER_ANOTHER_KEY_NAME;

  constructor() {
    super("Failed to decrypt: the value is corrupted, tampered with, or sealed under another key.");
  }
}

/** Matches by name, so a second copy of this module still recognises the refusal. */
export function isSealedUnderAnotherKey(error: unknown): boolean {
  return error instanceof Error && error.name === SEALED_UNDER_ANOTHER_KEY_NAME;
}

const MALFORMED_SEALED_VALUE_NAME = "MalformedSealedValueError";

/** The refusal for a value in no sealed shape, before any key is tried. */
export class MalformedSealedValueError extends Error {
  override readonly name = MALFORMED_SEALED_VALUE_NAME;
}

/** Matches by name, so a second copy of this module still recognises the refusal. */
export function isMalformedSealedValue(error: unknown): boolean {
  return error instanceof Error && error.name === MALFORMED_SEALED_VALUE_NAME;
}

/**
 * AES-256-GCM over a 32-byte key, sealed exactly as main's
 * `platform/app/src/utils/encryption.ts` did, so either side reads the other's
 * rows (ADR-155). The value never appears in a refusal.
 */
export function aesEncryption(key: Uint8Array): ProcessEncryption {
  if (key.byteLength !== KEY_BYTES) {
    throw new Error(
      `The encryption key decodes to ${key.byteLength} bytes of hex, and AES-256 needs 32.`,
    );
  }

  return {
    encrypt(plaintext) {
      const iv = randomBytes(INITIALISATION_VECTOR_BYTES);
      const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [iv, body, cipher.getAuthTag()].map((part) => part.toString("hex")).join(":");
    },
    decrypt(ciphertext) {
      const { iv, tag, body } = sealedParts(ciphertext);
      if (
        iv.byteLength !== INITIALISATION_VECTOR_BYTES ||
        tag.byteLength !== AUTHENTICATION_TAG_BYTES
      ) {
        throw new MalformedSealedValueError(
          "An encrypted value carries a malformed iv or authentication tag.",
        );
      }
      try {
        const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv, {
          authTagLength: AUTHENTICATION_TAG_BYTES,
        });
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
      } catch {
        throw new SealedUnderAnotherKeyError();
      }
    },
    derive: ({ purpose }) => aesEncryption(derivedKey({ key, purpose })),
  };
}

/**
 * The cipher while a key rotation is under way: every write seals under the
 * current key, and a read the current key refuses is tried under the previous one.
 */
export function rotatingEncryption({
  current,
  previous,
}: {
  current: ProcessEncryption;
  previous: ProcessEncryption;
}): ProcessEncryption {
  return {
    encrypt: (plaintext) => current.encrypt(plaintext),
    decrypt(ciphertext) {
      try {
        return current.decrypt(ciphertext);
      } catch (refusal) {
        try {
          return previous.decrypt(ciphertext);
        } catch {
          throw refusal;
        }
      }
    },
    derive: ({ purpose }) =>
      rotatingEncryption({
        current: current.derive({ purpose }),
        previous: previous.derive({ purpose }),
      }),
  };
}

/**
 * The secrets this process was started with, already resolved through the
 * chain in @langwatch/secrets. Reading one this process was not given is a
 * refusal naming the key, never an empty string.
 */
export function resolvedSecrets(values: Readonly<Record<string, string>>): SecretResolver {
  const frozen = Object.freeze({ ...values });
  return {
    read(key) {
      const value = frozen[key];
      if (value === void 0 || value.length === 0) {
        throw new Error(`This process was started without the secret "${key}".`);
      }
      return value;
    },
    find: (key) => frozen[key],
  };
}

/** Counters and observations as structured records, until meters are wired. */
export function loggedTelemetry(logger: Logger): Telemetry {
  return {
    count(name, value = 1, attributes) {
      logger.debug({ metric: name, value, attributes }, "telemetry count");
    },
    observe(name, value, attributes) {
      logger.debug({ metric: name, value, attributes }, "telemetry observation");
    },
  };
}
