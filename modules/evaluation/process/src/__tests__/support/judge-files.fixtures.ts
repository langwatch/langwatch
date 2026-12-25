/**
 * The judge's file reader over files held in memory, for a test that runs a judge.
 * @see modules/evaluation/specs/judge-media.feature
 */
import { type StoredObjectApi, StoredObjectNotFoundError } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { MemoryEvaluationMediaLinkChannel } from "../../channels/memory/memory.evaluation-media-link.channel.ts";
import { EvaluationJudgeMediaService } from "../../features/execution/services/evaluation-judge-media.service.ts";

export type JudgeTestFile = Readonly<{ mediaType: string; bytes: Uint8Array }>;

/**
 * Reads `stored` by "project/id" and `links` by address; any other file is not available. Each
 * stored file asked for is added to `opened`. The bytes of a `stalled` one never arrive, and
 * its stream is added to `closed` when the reader gives up on it.
 */
export function judgeFiles({
  stored = {},
  links = {},
  opened = [],
  stalled = [],
  closed = [],
  readTimeoutMs,
}: {
  stored?: Readonly<Record<string, JudgeTestFile>>;
  links?: Readonly<Record<string, JudgeTestFile>>;
  opened?: string[];
  stalled?: readonly string[];
  closed?: string[];
  readTimeoutMs?: number | undefined;
} = {}): EvaluationJudgeMediaService {
  const storedObjects = createApiFixture<StoredObjectApi>({
    readById: async ({ projectId, id }) => {
      const key = `${projectId}/${id}`;
      opened.push(key);
      if (stalled.includes(key)) {
        const row = { id, purpose: "trace", owner_kind: "trace", media_type: "image/png" };
        return { row: { ...row, size_bytes: 1 }, stream: stalledStream(() => closed.push(key)) };
      }
      const file = stored[key];
      if (!file) throw new StoredObjectNotFoundError();
      const { mediaType, bytes } = file;
      const size_bytes = bytes.byteLength;
      const row = { id, purpose: "trace", owner_kind: "trace", media_type: mediaType, size_bytes };
      return { row, stream: new Blob([Buffer.from(bytes)]).stream() };
    },
  });
  return EvaluationJudgeMediaService.create({
    storedObjects,
    links: MemoryEvaluationMediaLinkChannel.create(links),
    ...(readTimeoutMs === undefined ? {} : { readTimeoutMs }),
  });
}

/** A stream whose first bytes never arrive. */
function stalledStream(onClose: () => void): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<never>(() => undefined),
      return: async () => {
        onClose();
        return { done: true, value: undefined };
      },
    }),
  };
}
