import { Instance } from "./instance.ts";
import { Ksuid } from "./ksuid.ts";
import { Node } from "./node.ts";

/**
 * Singleton node instance with proper KSUID factory
 */
const node = new Node("prod", undefined, (components) => new Ksuid(components));

/**
 * @param input - The KSUID string to parse
 * @returns A Ksuid instance
 * @throws {Error} If the input is invalid or malformed
 */
export function parse(input: string): Ksuid {
  return Ksuid.parse(input);
}

/**
 * @param resource - The resource type (e.g., 'user', 'order', 'product')
 * @returns A new Ksuid instance
 */
export function generate(resource: string): Ksuid {
  return node.generate(resource);
}

/**
 * A KSUID derived instead of drawn at random: the same environment, resource, second and seed
 * bytes always give the same id, so callers that must all target one row agree on its id. The
 * first 12 seed bytes (a hash of what names the row) fill the instance and sequence fields.
 */
export function derive({
  environment,
  resource,
  timestamp,
  seed,
}: {
  environment: string;
  resource: string;
  timestamp: number;
  seed: Uint8Array;
}): Ksuid {
  if (seed.length < 12) throw new RangeError("A derived KSUID needs at least 12 seed bytes");
  const sequence = new DataView(seed.buffer, seed.byteOffset + 8, 4);
  return new Ksuid({
    environment,
    resource,
    timestamp,
    instance: new Instance(Instance.schemes.RANDOM, seed.slice(0, 8)),
    sequenceId: sequence.getUint32(0),
  });
}

export function getEnvironment(): string {
  return node.environment;
}

/**
 * @param value - The environment name (e.g., 'dev', 'staging', 'prod')
 */
export function setEnvironment(value: string): void {
  node.environment = value;
}

/**
 * Gets the current instance configuration
 * @returns The current Instance object
 */
export function getInstance(): Instance {
  return node.instance;
}

/**
 * @param value - The Instance object to use
 */
export function setInstance(value: Instance): void {
  node.instance = value;
}

// Export classes for advanced usage
export { Ksuid, Node, Instance };
export { KSUID_LAYOUTS } from "./types.ts";

// Export types
export type { InstanceScheme, InstanceSchemeType } from "./instance.ts";
export type {
  KsuidComponents,
  KsuidLayout,
  ParsedKsuid,
  PlatformInfo,
  CryptoProvider,
} from "./types.ts";

// Export constants
export {
  DECODED_LEN,
  ENCODED_LEN,
  KSUID_REGEX,
  PREFIX_REGEX,
  MAX_TIMESTAMP,
  MAX_DATE,
  ValidationError,
} from "./validation.ts";

// Export error classes
export { Base62Error } from "./base62.ts";

// Export platform detection functions
export { detectPlatform, getCryptoProvider, getRandomBytes } from "./platform.ts";

/** Resource prefixes: which KSUID belongs to which kind of row. */
export * from "./resources.ts";
