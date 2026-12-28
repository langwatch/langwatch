/**
 * @vitest-environment node
 * @see specs/observability/ai-error-content.feature
 */
import { NODE_LOG_SERIALIZERS } from "@langwatch/observability";
import { describe, expect, it } from "vitest";

import { HttpConnectorBlockChannel } from "../channels/http/http.connector-block.channel.ts";

describe("given a code runner that refuses a block", () => {
  describe("when the refusal is logged", () => {
    /** @scenario "A refusal of another service is logged by its status" */
    it("keeps the status, and the answer for the run only", async () => {
      const channel = HttpConnectorBlockChannel.create({
        transport: {
          endpoint: "http://code-runner.test",
          post: async () => new Response("the block crashed", { status: 503 }),
        },
      });

      const failure = await channel
        .post({ kind: "setup", workflow: {}, input: {}, timeoutMs: 1_000 })
        .catch((error: unknown) => error);
      const line = JSON.stringify(NODE_LOG_SERIALIZERS.error(failure));

      expect(String(failure)).toContain("the block crashed");
      expect(line).toContain('"httpStatus":503');
      expect(line).not.toContain("crashed");
    });
  });
});
