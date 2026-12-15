/**
 * The whole corpus: hand-made schemas, then the real ones of each source.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { DEEPEVAL_FIXTURES } from "./deepeval.fixtures.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import { HAND_MADE_FITS } from "./hand-made-fits.fixtures.ts";
import { HAND_MADE_REFUSED } from "./hand-made-refused.fixtures.ts";
import { INVALID_REFUSED } from "./invalid-refused.fixtures.ts";
import { OPENAI_FIXTURES } from "./openai.fixtures.ts";
import { PROMPTFOO_FIXTURES } from "./promptfoo.fixtures.ts";
import { RAGAS_FIXTURES } from "./ragas.fixtures.ts";
import { SCENARIO_FIXTURES } from "./scenario.fixtures.ts";
import { WRONG_FILL_REFUSED } from "./wrong-fill-refused.fixtures.ts";
import { WRONG_FILL_RIGHT } from "./wrong-fill-right.fixtures.ts";

export const HAND_MADE_FIXTURES: readonly SchemaFixture[] = [
  ...HAND_MADE_FITS,
  ...HAND_MADE_REFUSED,
  ...WRONG_FILL_RIGHT,
  ...WRONG_FILL_REFUSED,
  ...INVALID_REFUSED,
];

export const REAL_FIXTURES: readonly SchemaFixture[] = [
  ...DEEPEVAL_FIXTURES,
  ...RAGAS_FIXTURES,
  ...PROMPTFOO_FIXTURES,
  ...OPENAI_FIXTURES,
  ...SCENARIO_FIXTURES,
];

export const CORPUS: readonly SchemaFixture[] = [...HAND_MADE_FIXTURES, ...REAL_FIXTURES];
