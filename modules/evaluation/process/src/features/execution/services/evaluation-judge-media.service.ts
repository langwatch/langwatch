/**
 * Reads the images and audio a judge is asked about: a data URI as it is, a stored file of the
 * run's own project, or a public address behind the deployment's fence, each within the limits.
 * @see modules/evaluation/specs/judge-media.feature
 */
import { HandledError } from "@langwatch/handled-error";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";

import type { EvaluationMediaLinkChannel } from "../../../channels/evaluation-media-link.channel.ts";
import type {
  FoundJudgeMedia,
  JudgeMediaFile,
} from "../../../rules/evaluation-judge-media-scan.rules.ts";
import {
  JUDGE_AUDIO_MAX_BYTES,
  JUDGE_IMAGE_MEDIA_TYPES,
  JUDGE_MEDIA_MAX_FILES,
  JUDGE_MEDIA_MAX_TOTAL_BYTES,
  judgeImageMaxBytesOf,
  type JudgeMediaOutcome,
  judgeMediaTypeOf,
} from "../../../rules/evaluation-judge-media.rules.ts";

/** A file's bytes as its source gave them, before its type is checked. */
type JudgeFileRead =
  | { kind: "read"; mediaType: string; bytes: Uint8Array }
  | { kind: "not_available" }
  | { kind: "too_large" }
  | { kind: "cut" };

type EvaluationJudgeMediaDeps = Readonly<{
  storedObjects: Pick<StoredObjectApi, "readById">;
  links: EvaluationMediaLinkChannel;
}>;

type ReadCall = Readonly<{
  projectId: string;
  /** The judge's model, whose provider sets the image limit. */
  model: string | undefined;
  signal?: AbortSignal | undefined;
}>;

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
    const outcomes: JudgeMediaOutcome[] = [];
    let files = 0;
    let bytes = 0;
    for (const file of found) {
      if (files >= JUDGE_MEDIA_MAX_FILES || bytes >= JUDGE_MEDIA_MAX_TOTAL_BYTES) {
        outcomes.push({ kind: "left_out", why: "too_many" });
        continue;
      }
      const outcome = await this.readOne({ ...call, file });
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

  private async readOne({
    file,
    ...call
  }: ReadCall & { file: JudgeMediaFile }): Promise<JudgeMediaOutcome> {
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
    if (mediaType.startsWith("audio/")) return { kind: "sent", type: "audio", mediaType, bytes };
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
  }: ReadCall & { file: JudgeMediaFile; maxBytes: number }): Promise<JudgeFileRead> {
    switch (source.type) {
      case "cut":
        return { kind: "cut" };
      case "url":
        return this.deps.links.read({ url: source.url, maxBytes, signal });
      case "stored":
        // A run reads its own project's files only; a reference is text anyone could write.
        return source.projectId !== undefined && source.projectId !== projectId
          ? { kind: "not_available" }
          : this.storedBytesOf({ projectId, id: source.id, maxBytes });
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
  }: {
    projectId: string;
    id: string;
    maxBytes: number;
  }): Promise<JudgeFileRead> {
    let stored: Awaited<ReturnType<StoredObjectApi["readById"]>>;
    try {
      stored = await this.deps.storedObjects.readById({ projectId, id });
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "stored_object_not_found") {
        return { kind: "not_available" };
      }
      throw error;
    }
    if (!("stream" in stored)) return { kind: "not_available" };
    const chunks: Uint8Array[] = [];
    let size = stored.row.size_bytes > maxBytes ? stored.row.size_bytes : 0;
    for await (const chunk of stored.stream) {
      if (size > maxBytes) break;
      size += chunk.byteLength;
      chunks.push(chunk);
    }
    if (size > maxBytes) return { kind: "too_large" };
    return { kind: "read", mediaType: stored.row.media_type, bytes: Buffer.concat(chunks) };
  }
}
