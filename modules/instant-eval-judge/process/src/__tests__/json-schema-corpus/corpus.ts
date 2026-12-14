/**
 * The whole corpus: hand-made schemas, then the real ones of each source.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { SchemaFixture } from "./fixture-types.ts";
import { HAND_MADE_FITS } from "./hand-made-fits.fixtures.ts";
import { HAND_MADE_REFUSED } from "./hand-made-refused.fixtures.ts";

export const HAND_MADE_FIXTURES: readonly SchemaFixture[] = [
  ...HAND_MADE_FITS,
  ...HAND_MADE_REFUSED,
];

export const REAL_FIXTURES: readonly SchemaFixture[] = [];

export const CORPUS: readonly SchemaFixture[] = [...HAND_MADE_FIXTURES, ...REAL_FIXTURES];
