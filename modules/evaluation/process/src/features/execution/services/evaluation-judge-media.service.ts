/**
 * Reads the images and audio a judge is asked about: a data URI as it is, a stored file of the
 * run's own project, or a public address behind the deployment's fence, each within the limits.
 * @see modules/evaluation/specs/judge-media.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { JUDGE_AUDIO_MEDIA_TYPES } from "@langwatch/model-provider-contract";
import type { StoredObjectApi, StoredObjectByteStream } from "@langwatch/stored-object-contract";

import type { EvaluationMediaLinkChannel } from "../../../channels/evaluation-media-link.channel.ts";
import type {
  FoundJudgeMedia,
  JudgeMediaFile,
} from "../../../rules/evaluation-judge-media-scan.rules.ts";
import {
  JUDGE_AUDIO_MAX_BYTES,
  JUDGE_IMAGE_MEDIA_TYPES,
  JUDGE_MEDIA_MAX_FILES,
  JUDGE_MEDIA_MAX_OPENED,
  JUDGE_MEDIA_MAX_TOTAL_BYTES,
  JUDGE_MEDIA_READ_TIMEOUT_MS,
  judgeImageMaxBytesOf,
  type JudgeMediaOutcome,
  judgeMediaTypeOf,
} from "../../../rules/evaluation-judge-media.rules.ts";
import { untilAborted } from "./evaluation-until-aborted.service.ts";

/** A file's bytes as its source gave them, before its type is checked. */
type JudgeFileRead =
  | { kind: "read"; mediaType: string; bytes: Uint8Array }
  | { kind: "not_available" }
  | { kind: "not_opened" }
  | { kind: "too_large" }
  | { kind: "cut" };

type EvaluationJudgeMediaDeps = Readonly<{
  storedObjects: Pick<StoredObjectApi, "readById">;
  links: EvaluationMediaLinkChannel;
  /** How long one call reads files for, all of them together. */
  readTimeoutMs?: number;
}>;

type ReadCall = Readonly<{
  projectId: string;
  /** The judge's model, whose provider sets the image limit. */
  model: string | undefined;
  signal?: AbortSignal | undefined;
}>;

/** One file's read: `deadline` ends the reads of the whole call. */
type FileCall = ReadCall & Readonly<{ file: JudgeMediaFile; deadline: AbortSignal }>;

export class EvaluationJudgeMediaService {
  static create(deps: EvaluationJudgeMediaDeps): EvaluationJudgeMediaService {
    return new EvaluationJudgeMediaService(deps);
  }

  private constructor(private readonly deps: EvaluationJudgeMediaDeps) {}

  /** One outcome per file, in order, read one at a time so the total is never passed in memory. */
  async read({
    found,
    ...call
  }: ReadCall & { found: readonly FoundJudgeMedia[] }): Promise<JudgeMediaOutcome[]> {
    const deadline = AbortSignal.timeout(this.deps.readTimeoutMs ?? JUDGE_MEDIA_READ_TIMEOUT_MS);
    const outcomes: JudgeMediaOutcome[] = [];
    let opened = 0;
    let files = 0;
    let bytes = 0;
    for (const file of found) {
      call.signal?.throwIfAborted();
      if (files >= JUDGE_MEDIA_MAX_FILES || bytes >= JUDGE_MEDIA_MAX_TOTAL_BYTES) {
        outcomes.push({ kind: "left_out", why: "too_many" });
        continue;
      }
      if (file.source.type === "stored" || file.source.type === "url") {
        if (opened >= JUDGE_MEDIA_MAX_OPENED || deadline.aborted) {
          outcomes.push({ kind: "left_out", why: "not_opened" });
          continue;
        }
        opened += 1;
      }
      const outcome = await this.readOne({ ...call, deadline, file });
      if (outcome.kind !== "sent") {
        outcomes.push(outcome);
      } else if (bytes + outcome.bytes.byteLength > JUDGE_MEDIA_MAX_TOTAL_BYTES) {
        outcomes.push({ kind: "left_out", why: "too_many" });
      } else {
        outcomes.push(outcome);
        files += 1;
        bytes += outcome.bytes.byteLength;
      }
    }
    return outcomes;
  }

  private async readOne({ file, ...call }: FileCall): Promise<JudgeMediaOutcome> {
    const imageLimit = judgeImageMaxBytesOf(call.model);
    // A stored file's kind is known once it is read, so it is read up to the larger limit.
    const readLimit = file.kind === "image" ? imageLimit : JUDGE_AUDIO_MAX_BYTES;
    const read = await this.bytesOf({ ...call, file, maxBytes: readLimit });
    if (read.kind === "too_large") {
      return { kind: "left_out", why: "too_large", limitBytes: readLimit };
    }
    if (read.kind !== "read") return { kind: "left_out", why: read.kind };
    const { bytes } = read;
    const mediaType = judgeMediaTypeOf({ bytes, declared: read.mediaType });
    if (JUDGE_AUDIO_MEDIA_TYPES.includes(mediaType)) {
      return { kind: "sent", type: "audio", mediaType, bytes };
    }
    if (!JUDGE_IMAGE_MEDIA_TYPES.includes(mediaType)) {
      return { kind: "left_out", why: "unreadable_type", mediaType };
    }
    if (bytes.byteLength > imageLimit) {
      return { kind: "left_out", why: "too_large", limitBytes: imageLimit };
    }
    return { kind: "sent", type: "image", mediaType, bytes };
  }

  private async bytesOf({
    file: { source },
    projectId,
    maxBytes,
    signal,
    deadline,
  }: FileCall & { maxBytes: number }): Promise<JudgeFileRead> {
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    /** A file the call's own time ran out on is left out; a caller who stopped ends the call. */
    const orNotOpened = (error: unknown): JudgeFileRead => {
      if (signal?.aborted || !deadline.aborted) throw error;
      return { kind: "not_opened" };
    };
    switch (source.type) {
      case "cut":
        return { kind: "cut" };
      case "url":
        return this.deps.links.read({ url: source.url, maxBytes, signal: stop }).catch(orNotOpened);
      case "stored":
        // A run reads its own project's files only; a reference is text anyone could write.
        return source.projectId !== undefined && source.projectId !== projectId
          ? { kind: "not_available" }
          : this.storedBytesOf({ projectId, id: source.id, maxBytes, signal: stop }).catch(
              orNotOpened,
            );
      case "data": {
        if ((source.base64.length * 3) / 4 > maxBytes + 2) return { kind: "too_large" };
        const bytes = Buffer.from(source.base64, "base64");
        if (bytes.byteLength === 0) return { kind: "cut" };
        return { kind: "read", mediaType: source.mediaType, bytes };
      }
    }
  }

  private async storedBytesOf({
    projectId,
    id,
    maxBytes,
    signal,
  }: {
    projectId: string;
    id: string;
    maxBytes: number;
    signal: AbortSignal;
  }): Promise<JudgeFileRead> {
    let stored: Awaited<ReturnType<StoredObjectApi["readById"]>>;
    try {
      stored = await untilAborted({
        work: this.deps.storedObjects.readById({ projectId, id }),
        signal,
      });
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "stored_object_not_found") {
        return { kind: "not_available" };
      }
      throw error;
    }
    if (!("stream" in stored)) return { kind: "not_available" };
    const { row, stream } = stored;
    const read = await readUpTo({ stream, declared: row.size_bytes, maxBytes, signal });
    return read.kind === "read" ? { ...read, mediaType: row.media_type } : read;
  }
}

/** The stream's bytes up to a limit; past it, or once the signal aborts, the stream is closed. */
async function readUpTo({
  stream,
  declared,
  maxBytes,
  signal,
}: {
  stream: StoredObjectByteStream;
  declared: number;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<{ kind: "read"; bytes: Uint8Array } | { kind: "too_large" }> {
  const iterator = stream[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (declared <= maxBytes) {
      const next = await untilAborted({ work: iterator.next(), signal });
      if (next.done) return { kind: "read", bytes: Buffer.concat(chunks) };
      size += next.value.byteLength;
      if (size > maxBytes) break;
      chunks.push(next.value);
    }
    return { kind: "too_large" };
  } finally {
    // Not awaited: a stream that stalled answers this only once its pending chunk arrives.
    iterator.return?.().catch(() => undefined);
  }
}
