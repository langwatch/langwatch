/**
 * @vitest-environment node
 * @see specs/nlp-go/worker-start.feature
 * Live channels are built only over live stores (§7), so a secret one reads without its module
 * declaring it refuses the boot here and in no memory boot.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  bootIsolatedLiveWorker,
  ISOLATED_BOOT_TIMEOUT_MS,
  liveStoresConfigured,
  type LiveWorker,
} from "./worker-live.fixture.ts";

/** Its own Redis database keeps this worker's keys and jobs from every other test process. */
const REDIS_DB_INDEX = "11";

const SECRET_CASES: readonly { secret: string; environment: Readonly<Record<string, string>> }[] = [
  { secret: "set", environment: { LANGWATCH_NLP_INTERNAL_SECRET: "synthetic-nlp-secret" } },
  { secret: "not set", environment: {} },
];

describe.skipIf(!liveStoresConfigured)("given an NLP service is configured", () => {
  let worker: LiveWorker | undefined;

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  describe("when the worker boots over live stores", () => {
    /** @scenario "The worker starts with an NLP service, with and without the internal secret" */
    it.each(SECRET_CASES)(
      "starts with the internal secret $secret",
      async ({ environment }) => {
        worker = await bootIsolatedLiveWorker({
          redisDbIndex: REDIS_DB_INDEX,
          environment: { LANGWATCH_NLP_SERVICE: "http://127.0.0.1:9", ...environment },
        });

        expect(worker.application).toBeDefined();
      },
      ISOLATED_BOOT_TIMEOUT_MS,
    );
  });
});
