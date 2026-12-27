import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import IORedis, { type Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GroupQueueRuntimeDefinition } from "../contracts.ts";
import { GroupQueueError } from "../errors.ts";
import { GroupQueueProcessor, JOB_RETRY_CONFIG } from "../groupQueue.ts";
import { encodeJobEnvelope, withJobAttempt } from "../jobEnvelope.ts";
import { GroupStagingScripts } from "../scripts.ts";
import { createTenantId } from "../storage.ts";
import { TieredBlobStore } from "../tieredBlobStore.ts";
import {
  FlakyObjectStore,
  InMemoryJobBlobStore,
  InMemoryObjectStore,
  incompressible,
  mintTestUri,
} from "./blob-test-doubles.ts";

type TestPayload = {
  id: string;
  groupId: string;
  value: string;
  // Caller-controlled routing fields (allowed through the __* guard — see
  // group-queue.gq2.integration.test.ts). Optional so plain sends still work.
  __pipelineName?: string;
  __jobType?: string;
  __jobName?: string;
};

// Tenant prefix for groupIds so GQ2 (content-addressed, tenant-namespaced)
// offload activates — see jobEnvelope.ts's projectIdFor / tenantIdFromGroupId.
const TENANT = "proj1";
const PROJECT = createTenantId(TENANT);
const STORAGE_DESTINATION = async () => ({
  kind: "s3" as const,
  bucket: "test-bucket",
});

// > the 256 KiB s3 threshold once gzipped (see group-queue.gq2.integration.test.ts).
const OFFLOADABLE_S3_VALUE = () => incompressible(768 * 1024);

describe("GroupQueueProcessor — decode-drop durability (#5538)", () => {
  let redis: Redis;
  let queues: GroupQueueProcessor<TestPayload>[];

  const meter = createRecordingMeterProvider();

  beforeAll(() => {
    meter.install();
    redis = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
      maxRetriesPerRequest: 0,
    });
  });

  beforeEach(() => {
    queues = [];
  });

  afterEach(async () => {
    await Promise.all(queues.map((q) => q.close().catch(() => {})));
    // Scoped to this suite's hash-tagged namespace — never a global
    // flushall, which would race with parallel integration suites on the
    // shared Redis (see group-queue.gq2.integration.test.ts).
    const keys = await redis.keys("{test/gqdrop/*");
    if (keys.length > 0) await redis.del(...keys);
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    meter.uninstall();
    await redis.quit();
  });

  function freshName(): string {
    return `{test/gqdrop/${crypto.randomUUID().slice(0, 8)}}`;
  }

  function newQueue({
    name,
    processFn,
    consumerEnabled,
    objectStore,
    keepsPlace,
  }: {
    name: string;
    processFn: (payload: TestPayload) => Promise<void>;
    consumerEnabled: boolean;
    objectStore: InMemoryObjectStore;
    keepsPlace?: (payload: TestPayload) => boolean;
  }): GroupQueueProcessor<TestPayload> {
    const definition: GroupQueueRuntimeDefinition<TestPayload> = {
      name,
      groupKey: (p) => p.groupId,
      identify: (p) => p.id,
      process: processFn,
      keepsPlace,
    };
    const queue = new GroupQueueProcessor<TestPayload>(definition, redis, {
      consumerEnabled,
      objectStoreFor: () => objectStore,
      mintUri: mintTestUri,
      resolveStorageDestination: STORAGE_DESTINATION,
    });
    queues.push(queue);
    return queue;
  }

  const blockedMembers = (name: string) => redis.smembers(`${name}:gq:blocked`);
  const storedErrorMessage = (name: string, groupId: string) =>
    redis.hget(`${name}:gq:group:${groupId}:error`, "message");
  const completedStat = (name: string) => redis.get(`${name}:gq:stats:completed`);

  /** All `gq_jobs_dropped_total` samples recorded for this test's queue. */
  async function dropsFor(name: string) {
    return meter.recorded
      .filter((r) => r.instrument === "gq_jobs_dropped_total" && r.attributes.queue_name === name)
      .map((r) => ({ labels: r.attributes, value: r.value }));
  }

  /**
   * Stages a GQ2 s3-tier job directly (bypassing the dispatch loop) whose stored bytes are then
   * mutated by the caller before a consumer claims it — so the corruption/deletion can never
   * race the queue's own dispatcher.
   */
  async function stageOffloaded({
    name,
    groupId,
    objectStore,
    extra,
  }: {
    name: string;
    groupId: string;
    objectStore: InMemoryObjectStore;
    extra?: Partial<TestPayload>;
  }): Promise<void> {
    const staging = newQueue({
      name,
      processFn: async () => {},
      consumerEnabled: false,
      objectStore,
    });
    await staging.waitUntilReady();
    await staging.send({
      id: "victim",
      groupId,
      value: OFFLOADABLE_S3_VALUE(),
      ...extra,
    });
  }

  /**
   * Serves and stores normally, but starts rejecting `put` after N writes — so
   * the initial stage succeeds and a LATER re-encode fails. That is the only
   * way to reach the retry-re-encode discard site.
   */
  class PutFailsAfterObjectStore extends InMemoryObjectStore {
    private putsLeft: number;
    constructor(putsBeforeFailing: number) {
      super();
      this.putsLeft = putsBeforeFailing;
    }
    override async put(uri: string, bytes: Buffer): Promise<void> {
      if (this.putsLeft <= 0) throw new Error("blob store unavailable on write");
      this.putsLeft--;
      return super.put(uri, bytes);
    }
  }

  describe("given a job whose retry cannot re-encode its payload", () => {
    describe("when the retry's re-encode fails", () => {
      it("counts the discard with the retry-encode-failed reason", async () => {
        // The 5th discard site, and the only one that had NO test and no
        // @unimplemented marker until a review counted them (#5538). It decodes
        // fine, then process() throws, then the retry's re-encode dies — so it
        // never reaches the decode drop branch the other tests exercise.
        const name = freshName();
        const groupId = `${TENANT}/retry-encode-fails`;
        const objectStore = new PutFailsAfterObjectStore(1); // stage ok, re-encode fails

        const consumer = newQueue({
          name,
          // A plain Error is retryable (isRetryableJobError → not CRITICAL), so
          // this drives the job into the retry path rather than the fail-safe.
          processFn: async () => {
            throw new Error("handler blew up");
          },
          consumerEnabled: true,
          objectStore,
        });
        await consumer.waitUntilReady();
        await consumer.send({
          id: "retry-victim",
          groupId,
          value: OFFLOADABLE_S3_VALUE(),
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 15000, interval: 100 },
        );

        const [entry] = await dropsFor(name);
        // Revert-check: before #5538 this site logged, INCR'd stats:completed as
        // a SUCCESS, and incremented only gqRetryEncodeFailuresTotal — nothing
        // named it a drop. Reverting removes gq_jobs_dropped_total entirely, so
        // dropsFor() stays empty and the waitFor above times out.
        expect(entry!.labels.reason).toBe("retry_encode_failed");
        // Unlike body-present decode failures, this path retires its lease: the body was
        // already read, so keeping the lease buys a later worker nothing. Shared bytes remain
        // for lazy lifecycle reclaim. Polled rather than asserted once: the drop counter
        // increments in process memory, while the release is a Redis round-trip issued after
        // it, so the two are not observable at the same instant.
        await vi.waitFor(
          async () => {
            expect(await redis.keys(`${name}:gq:blobleases:*`)).toHaveLength(0);
          },
          { timeout: 15000, interval: 100 },
        );
        expect(objectStore.deleted).toHaveLength(0);
        expect(objectStore.store.size).toBe(1);
        // AC8 still holds here: a discard is not a completion.
        expect(await completedStat(name)).toBeNull();
      });
    });
  });

  describe("given a staged job whose body is present but cannot be decoded", () => {
    describe("when a worker claims the group and the decode fails", () => {
      /** @scenario a body-present decode failure does not destroy the body it could not read */
      it("retires the lease without deleting the blob", async () => {
        const name = freshName();
        const groupId = `${TENANT}/body-present-release`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        // Body PRESENT, unreadable to this worker — the rolling-deploy
        // codec-skew shape (ADR-030), not an eviction. The key is left
        // present; only its bytes are replaced.
        expect(objectStore.store.size).toBe(1);
        for (const uri of objectStore.store.keys()) {
          objectStore.store.set(uri, Buffer.from("not a valid gzip body"));
        }

        const processed = vi.fn<(p: TestPayload) => Promise<void>>();
        newQueue({
          name,
          processFn: processed,
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        expect(processed).not.toHaveBeenCalled();
        expect(await redis.keys(`${name}:gq:blobleases:*`)).toHaveLength(0);
        expect(objectStore.deleted).toEqual([]);
        expect(objectStore.store.size).toBe(1);
      });

      it("leaves the body readable from the blob store afterwards", async () => {
        const name = freshName();
        const groupId = `${TENANT}/body-present-readable`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        const [uri] = [...objectStore.store.keys()];
        const corrupted = Buffer.from("not a valid gzip body");
        objectStore.store.set(uri!, corrupted);

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        // Still there — a later worker that understood the codec could
        // still have read it. The exact bytes we left it with are exactly
        // what remains, proving nothing further touched the object.
        expect(objectStore.store.has(uri!)).toBe(true);
        expect(objectStore.store.get(uri!)).toEqual(corrupted);
      });
    });
  });

  describe("given a staged job whose referenced blob is genuinely gone", () => {
    describe("when a worker claims the group and the decode fails", () => {
      /** @scenario "a missing-blob drop releases the absent blob's holder" */
      it("releases the blob's lease without eager object deletion", async () => {
        const name = freshName();
        const groupId = `${TENANT}/missing-blob-release`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        const [uri] = [...objectStore.store.keys()];
        // Genuinely gone (TTL reclaim / manual purge), not corrupt: delete
        // the object outright rather than mutating its bytes.
        objectStore.store.delete(uri!);

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        // There is nothing left to preserve, so the lease is retired. The
        // application still never issues an eager shared-object delete.
        expect(await redis.keys(`${name}:gq:blobleases:*`)).toHaveLength(0);
        expect(objectStore.deleted).toHaveLength(0);
      });
    });
  });

  describe("given a drop with a full envelope header", () => {
    describe("when a worker claims the group and the decode fails", () => {
      /** @scenario a drop names which pipeline and job lost the event */
      it("counts the loss once with the queue, pipeline, job type, and job name", async () => {
        const name = freshName();
        const groupId = `${TENANT}/labelled-drop`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({
          name,
          groupId,
          objectStore,
          extra: {
            __pipelineName: "billing",
            __jobType: "fold",
            __jobName: "governanceOcsfEventsSync",
          },
        });

        for (const uri of objectStore.store.keys()) {
          objectStore.store.set(uri, Buffer.from("not a valid gzip body"));
        }

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        const [entry] = await dropsFor(name);
        // The whole point of the full label set: a bare {queue_name, reason} can't tell a
        // dropped UI broadcast from a dropped billing event. Asserting the exact identity (not
        // just "non-zero") is deliberate — "unknown" in any of these fields would still make
        // this pass a weaker assertion, and "unknown" is exactly the failure this AC exists to
        // catch.
        expect(entry!.value).toBe(1);
        expect(entry!.labels).toEqual({
          queue_name: name,
          pipeline_name: "billing",
          job_type: "fold",
          job_name: "governanceOcsfEventsSync",
          reason: "body_unreadable",
        });
      });
    });
  });

  describe("given a group whose staged job cannot be decoded", () => {
    describe("when a worker claims the group and the decode fails", () => {
      it("does not move the group to the blocked set", async () => {
        const name = freshName();
        const groupId = `${TENANT}/stays-live`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        for (const uri of objectStore.store.keys()) {
          objectStore.store.set(uri, Buffer.from("not a valid gzip body"));
        }

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        // dropStagedJob completes the slot (scripts.complete) rather than
        // parking it (restageAndBlock) — a missing/unreadable body never
        // comes back, so parking would freeze the aggregate forever.
        expect(await blockedMembers(name)).not.toContain(groupId);
      });

      /** @scenario a decode failure leaves the group live for its next job */
      /** @scenario "An unreadable job does not wedge its group" */
      it("dispatches the next job staged under the same group id normally", async () => {
        const name = freshName();
        const groupId = `${TENANT}/next-job-dispatches`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        for (const uri of objectStore.store.keys()) {
          objectStore.store.set(uri, Buffer.from("not a valid gzip body"));
        }

        const processed = vi.fn<(p: TestPayload) => Promise<void>>();
        const consumer = newQueue({
          name,
          processFn: processed,
          consumerEnabled: true,
          objectStore,
        });
        await consumer.waitUntilReady();

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        await consumer.send({ id: "next", groupId, value: "small-ok-value" });

        await vi.waitFor(
          () => {
            expect(processed).toHaveBeenCalledTimes(1);
          },
          { timeout: 5000, interval: 50 },
        );
        expect(processed.mock.calls[0]![0].id).toBe("next");
      });
    });
  });

  describe("given a group whose completed-jobs count is known", () => {
    describe("when a worker claims the group and the staged job is dropped on decode failure", () => {
      /** @scenario a dropped job is not counted as a completed job */
      it("leaves the completed-jobs count unchanged", async () => {
        const name = freshName();
        const groupId = `${TENANT}/completed-count`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        for (const uri of objectStore.store.keys()) {
          objectStore.store.set(uri, Buffer.from("not a valid gzip body"));
        }

        // A prior genuine success, so "unchanged" is a real before/after
        // comparison rather than a vacuous null-stays-null check.
        await redis.set(`${name}:gq:stats:completed`, "3");

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        // Revert-check: before the fix, the drop path's complete() call had
        // no way to signal "discarded, not processed" — COMPLETE_LUA always
        // INCRd stats:completed, so this would read "4".
        expect(await completedStat(name)).toBe("3");
      });
    });
  });

  describe("given a group carrying a recorded error from a previous failure", () => {
    describe("when a worker claims the group and the staged job is dropped on decode failure", () => {
      /** @scenario a dropped job does not erase the group's recorded error */
      it("leaves the group's recorded error intact", async () => {
        const name = freshName();
        const groupId = `${TENANT}/error-survives`;
        const objectStore = new InMemoryObjectStore();
        await stageOffloaded({ name, groupId, objectStore });

        for (const uri of objectStore.store.keys()) {
          objectStore.store.set(uri, Buffer.from("not a valid gzip body"));
        }

        await redis.hset(
          `${name}:gq:group:${groupId}:error`,
          "message",
          "boom from a previous failure",
        );

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        // Revert-check: COMPLETE_LUA's pre-fix behaviour unconditionally
        // DEL'd this key on every completion, including a discarded job —
        // so ops lost the diagnostic trail for the failure right when a new
        // one occurred.
        expect(await storedErrorMessage(name, groupId)).toBe("boom from a previous failure");
      });
    });
  });

  describe("given a staged job whose blob store is temporarily unreachable", () => {
    describe("when a worker claims the group and the decode fails", () => {
      /** @scenario a transient blob-store error still retries instead of dropping */
      it("re-stages the job for retry instead of completing it", async () => {
        const name = freshName();
        const groupId = `${TENANT}/transient-retries`;
        const flaky = new FlakyObjectStore(1); // fails once, then serves
        const received: TestPayload[] = [];
        newQueue({
          name,
          processFn: async (p) => {
            received.push(p);
          },
          consumerEnabled: true,
          objectStore: flaky,
        });

        await queues[0]!.waitUntilReady();
        await queues[0]!.send({
          id: "s1",
          groupId,
          value: OFFLOADABLE_S3_VALUE(),
        });

        // The handler eventually runs despite the first transient
        // failure — it could only get here via a re-stage, since a drop
        // would never call the handler at all.
        await vi.waitFor(() => expect(received).toHaveLength(1), {
          timeout: 15000,
          interval: 100,
        });
      }, 20000);

      it("does not increment the drop counter", async () => {
        const name = freshName();
        const groupId = `${TENANT}/transient-no-drop`;
        const flaky = new FlakyObjectStore(1);
        const received: TestPayload[] = [];
        newQueue({
          name,
          processFn: async (p) => {
            received.push(p);
          },
          consumerEnabled: true,
          objectStore: flaky,
        });

        await queues[0]!.waitUntilReady();
        await queues[0]!.send({
          id: "s1",
          groupId,
          value: OFFLOADABLE_S3_VALUE(),
        });

        await vi.waitFor(() => expect(received).toHaveLength(1), {
          timeout: 15000,
          interval: 100,
        });

        // Revert-check: pre-fix, TransientBlobStoreError still routed
        // through handleTransientDecode (this was already correct before
        // #5538 — see ADR-030 §2), so this specific assertion mainly
        // guards against a regression that widens the drop path to catch
        // transient errors too.
        expect(await dropsFor(name)).toHaveLength(0);
      }, 20000);
    });
  });

  describe("given a job that keeps its place, waits, and then cannot be read for a moment", () => {
    describe("when another job of its group is due", () => {
      /** @scenario "A job that keeps its place stays first while its body cannot be read" */
      it("runs the other job only after the one that keeps its place", async () => {
        const name = freshName();
        const groupId = `${TENANT}/keeps-place`;
        class FailsOnceAfterWait extends InMemoryObjectStore {
          failuresLeft = 0;
          override async get(uri: string) {
            if (this.failuresLeft > 0) {
              this.failuresLeft -= 1;
              throw new Error("transient ECONNRESET");
            }
            return super.get(uri);
          }
        }
        const objectStore = new FailsOnceAfterWait();
        const runs: string[] = [];
        const queue = newQueue({
          name,
          processFn: async ({ id }) => {
            runs.push(id);
            if (runs.length > 1) return;
            objectStore.failuresLeft = 1;
            throw new GroupQueueError({
              queueName: name,
              operation: "process",
              message: "the work this job waits on is still running",
              waiting: true,
              retryAfterMs: 1_000,
            });
          },
          consumerEnabled: true,
          objectStore,
          keepsPlace: ({ id }) => id === "held",
        });
        await queue.waitUntilReady();

        await queue.send({ id: "held", groupId, value: OFFLOADABLE_S3_VALUE() });
        await vi.waitFor(() => expect(runs).toEqual(["held"]), { timeout: 10_000, interval: 20 });
        await queue.send({ id: "other", groupId, value: "small" });

        await vi.waitFor(() => expect(runs).toHaveLength(3), { timeout: 15_000, interval: 50 });
        expect(objectStore.failuresLeft).toBe(0);
        expect(runs).toEqual(["held", "held", "other"]);
      }, 30_000);
    });
  });

  describe("given a staged job whose blob store stays unreachable for every retry attempt", () => {
    describe("when the job exhausts its retry budget", () => {
      // One `@scenario` per JSDoc: the parity checker scans forward from the
      // end of each annotation for the `it(` call, and only skips whole
      // comment blocks — so in a single multi-line block every annotation but
      // the last silently fails to bind.
      /** @scenario the transient retry ladder's terminal counts the job it gives up on */
      /** @scenario A body that stays unreachable is given up on at the end of the ladder */
      it("increments the drop counter with the transient-exhausted reason", async () => {
        const name = freshName();
        const groupId = `${TENANT}/transient-exhausted`;
        // handleTransientDecode reads the attempt count straight from the envelope's header
        // machinery (`__attempt`, see jobEnvelope.ts's readJobAttempt/withJobAttempt — the
        // legacy id-segment marker this test originally crafted has been retired).
        const craftedStagedJobId = "victim";

        const flaky = new FlakyObjectStore(1); // one failure is all that's needed
        const encodeTiered = new TieredBlobStore({
          redisBlobs: new InMemoryJobBlobStore(),
          objectStoreFor: () => flaky,
          mintUri: mintTestUri,
          resolveDestination: STORAGE_DESTINATION,
        });
        const envelope = withJobAttempt({
          value: await encodeJobEnvelope({
            jobData: {
              id: "victim",
              groupId,
              value: OFFLOADABLE_S3_VALUE(),
              __pipelineName: "billing",
              __jobType: "fold",
              __jobName: "governanceOcsfEventsSync",
            },
            tieredBlobs: encodeTiered,
            projectId: PROJECT,
            writesEnabled: true,
            queueName: name,
          }),
          attempt: JOB_RETRY_CONFIG.maxAttempts,
        });

        const scripts = new GroupStagingScripts(redis, name);
        await scripts.stageBatch([
          {
            stagedJobId: craftedStagedJobId,
            groupId,
            dispatchAfterMs: Date.now(),
            dedupId: "",
            dedupTtlMs: 0,
            jobDataJson: envelope,
          },
        ]);
        // The stage transaction publishes the lease with the job. Without
        // this assertion, the later no-delete check could pass vacuously.
        expect(await redis.keys(`${name}:gq:blobleases:*`)).toHaveLength(1);

        newQueue({
          name,
          processFn: async () => {},
          consumerEnabled: true,
          objectStore: flaky,
        });

        await vi.waitFor(
          async () => {
            expect(await dropsFor(name)).toHaveLength(1);
          },
          { timeout: 10000, interval: 100 },
        );

        const [entry] = await dropsFor(name);
        // Revert-check: before #5538 this terminal never counted the loss —
        // an operator saw nothing while an event that could not recover via
        // replay was thrown away.
        expect(entry!.labels.reason).toBe("transient_exhausted");
        // The terminal retires its lease but leaves shared object bytes to
        // the durable-store lifecycle.
        expect(await redis.keys(`${name}:gq:blobleases:*`)).toHaveLength(0);
        expect(flaky.deleted).toEqual([]);
      }, 20000);
    });
  });
});
