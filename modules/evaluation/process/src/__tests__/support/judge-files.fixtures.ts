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
 * stored file asked for is added to `opened`.
 */
export function judgeFiles({
  stored = {},
  links = {},
  opened = [],
}: {
  stored?: Readonly<Record<string, JudgeTestFile>>;
  links?: Readonly<Record<string, JudgeTestFile>>;
  opened?: string[];
} = {}): EvaluationJudgeMediaService {
  type StoredFile = Awaited<ReturnType<StoredObjectApi["readById"]>>;
  const storedObjects = createApiFixture<StoredObjectApi>({
    readById: async ({ projectId, id }) => {
      opened.push(`${projectId}/${id}`);
      const file = stored[`${projectId}/${id}`];
      if (!file) throw new StoredObjectNotFoundError();
      const { mediaType, bytes } = file;
      const row = { media_type: mediaType, size_bytes: bytes.byteLength };
      return { row, stream: new Blob([Buffer.from(bytes)]).stream() } as unknown as StoredFile;
    },
  });
  return EvaluationJudgeMediaService.create({
    storedObjects,
    links: MemoryEvaluationMediaLinkChannel.create(links),
  });
}
