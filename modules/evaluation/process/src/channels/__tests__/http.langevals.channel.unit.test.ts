/**
 * Whether a langevals request goes inline or through a parked payload:
 * at/below the threshold, inline; up to the per-kind cap, parked with a
 * presigned URL in the header; above the cap, refused before any network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HttpLangevalsChannel } from "../http/http.langevals.channel.ts";
import {
  type LangevalsPayloadStaging,
  type LangevalsPost,
  type LangevalsPostConfig,
  PayloadTooLargeError,
  STAGED_PAYLOAD_HEADER,
  type StagedLangevalsPayload,
} from "../langevals.channel.ts";

type StagedCall = {
  projectId: string;
  keyPrefix: string;
  bytes: number;
  ttlSeconds: number;
};

class RecordingStaging implements LangevalsPayloadStaging {
  readonly staged: StagedCall[] = [];
  readonly discarded: string[] = [];

  async stage(input: {
    projectId: string;
    keyPrefix: string;
    serialized: Buffer;
    ttlSeconds: number;
  }): Promise<StagedLangevalsPayload> {
    const key = `${input.keyPrefix}/${this.staged.length}.json`;
    this.staged.push({
      projectId: input.projectId,
      keyPrefix: input.keyPrefix,
      bytes: input.serialized.byteLength,
      ttlSeconds: input.ttlSeconds,
    });
    const discarded = this.discarded;
    return {
      url: `https://storage.example/${encodeURIComponent(key)}?signed=yes&expires=${input.ttlSeconds}`,
      discard: async () => {
        discarded.push(key);
      },
    };
  }
}

const CONFIG: LangevalsPostConfig = {
  stagingThresholdBytes: 1_000,
  stagingTtlSeconds: 600,
  evaluationMaxPayloadBytes: 5_000,
};

const fetchCalls: { url: string; init: RequestInit | undefined }[] = [];

const headersOf = (index: number): Record<string, string> =>
  Object.fromEntries(new Headers(fetchCalls[index]?.init?.headers).entries());

beforeEach(() => {
  fetchCalls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      fetchCalls.push({ url, init });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
});

describe("given a deployment that parks payloads over a threshold", () => {
  const adapterWith = (staging: RecordingStaging) => ({
    post: (input: Omit<LangevalsPost, "staging">) =>
      HttpLangevalsChannel.create({ config: CONFIG }).post({ ...input, staging }),
  });

  describe("when the body is below the staging threshold", () => {
    /** @scenario "Small eval payload posts inline" */
    it("posts the body itself, and parks nothing", async () => {
      const staging = new RecordingStaging();

      await adapterWith(staging).post({
        url: "https://langevals.test/openai/factuality/evaluate",
        body: { small: "payload" },
        projectId: "project_unit_a",
        kind: "evaluation",
      });

      expect(staging.staged).toHaveLength(0);
      expect(fetchCalls).toHaveLength(1);
      const init = fetchCalls[0]!.init!;
      expect(init.method).toBe("POST");
      expect(init.body).toEqual(Buffer.from(JSON.stringify({ small: "payload" })));
      expect(headersOf(0)["content-type"]).toBe("application/json");
      expect(headersOf(0)[STAGED_PAYLOAD_HEADER.toLowerCase()]).toBeUndefined();
    });
  });

  describe("when the body is over the threshold but under the cap", () => {
    /** @scenario "Large evaluation payload stages via presigned URL" */
    it("parks the body and sends only the presigned URL", async () => {
      const staging = new RecordingStaging();

      await adapterWith(staging).post({
        url: "https://langevals.test/openai/factuality/evaluate",
        body: { data: "x".repeat(2_000) },
        projectId: "project_unit_b",
        kind: "evaluation",
      });

      expect(staging.staged).toHaveLength(1);
      expect(staging.staged[0]!.keyPrefix).toBe("langevals-staging/project_unit_b/evaluation");
      expect(staging.staged[0]!.ttlSeconds).toBe(600);

      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]!.init!.body).toBeUndefined();
      expect(headersOf(0)[STAGED_PAYLOAD_HEADER.toLowerCase()]).toContain(
        "https://storage.example/",
      );
      expect(headersOf(0)[STAGED_PAYLOAD_HEADER.toLowerCase()]).toContain("signed=yes");
    });

    /** @scenario "A tenantless PII batch over the staging threshold posts inline" */
    it("posts a call that names no project inline, since there is no project to park it under", async () => {
      const staging = new RecordingStaging();

      await adapterWith(staging).post({
        url: "https://langevals.test/presidio/pii_detection/evaluate",
        body: { data: "x".repeat(2_000) },
        kind: "evaluation",
      });

      expect(staging.staged).toHaveLength(0);
      expect(fetchCalls).toHaveLength(1);
      expect(headersOf(0)[STAGED_PAYLOAD_HEADER.toLowerCase()]).toBeUndefined();
    });

    /** @scenario "Staged S3 object is deleted after the upstream responds" */
    it("discards exactly the object it parked once the upstream has answered", async () => {
      const staging = new RecordingStaging();

      await adapterWith(staging).post({
        url: "https://langevals.test/openai/factuality/evaluate",
        body: { data: "x".repeat(2_000) },
        projectId: "project_unit_cleanup",
        kind: "evaluation",
      });

      expect(staging.discarded).toEqual([
        "langevals-staging/project_unit_cleanup/evaluation/0.json",
      ]);
    });
  });

  describe("when the body is over the hard cap", () => {
    /** @scenario "Eval payload above the eval hard cap is rejected before any network call" */
    it("refuses before anything is parked or sent", async () => {
      const staging = new RecordingStaging();

      await expect(
        adapterWith(staging).post({
          url: "https://langevals.test/openai/factuality/evaluate",
          body: { traces: "x".repeat(6_000) },
          projectId: "project_unit_c",
          kind: "evaluation",
        }),
      ).rejects.toBeInstanceOf(PayloadTooLargeError);

      expect(staging.staged).toHaveLength(0);
      expect(fetchCalls).toHaveLength(0);
    });
  });
});

describe("given a deployment that configured no staging threshold", () => {
  describe("when a payload far over the threshold is posted", () => {
    /** @scenario "Self-hosted langevals never stages regardless of payload size" */
    it("posts it inline, because there is no synchronous body cap to dodge", async () => {
      const staging = new RecordingStaging();
      const adapter = HttpLangevalsChannel.create({
        config: {
          stagingThresholdBytes: undefined,
          stagingTtlSeconds: 600,
          evaluationMaxPayloadBytes: 50_000,
        },
      });

      await adapter.post({
        staging,
        url: "https://langevals.test/openai/factuality/evaluate",
        body: { data: "x".repeat(20_000) },
        projectId: "project_unit_e",
        kind: "evaluation",
      });

      expect(staging.staged).toHaveLength(0);
      expect(fetchCalls).toHaveLength(1);
      expect(headersOf(0)[STAGED_PAYLOAD_HEADER.toLowerCase()]).toBeUndefined();
    });
  });
});
