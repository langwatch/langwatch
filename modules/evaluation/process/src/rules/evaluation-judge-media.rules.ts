/**
 * The limits an LLM judge's images and audio are held to, and the judge's content once each file
 * is read: its label in the text, its part in the request, and what is said of one left out.
 * @see modules/evaluation/specs/judge-media.feature
 */
import type { EvaluationJudgedOn, EvaluatorFailureCause } from "@langwatch/evaluation-contract";
import {
  type JudgeContentPart,
  ModelInputUnsupportedError,
} from "@langwatch/model-provider-contract";
import { z } from "zod";

import {
  type FoundJudgeMedia,
  type JudgeMediaScan,
  replaceMediaTokens,
} from "./evaluation-judge-media-scan.rules.ts";

const unsupportedInputSchema = z.object({
  model: z.string(),
  kinds: z.array(z.enum(["image", "audio"])),
});

const MEGABYTE = 1_000_000;

/** Files one judge call carries. */
export const JUDGE_MEDIA_MAX_FILES = 8;
/** One image. Claude takes 5 MB of base64, which is 3.75 MB of image. */
export const JUDGE_IMAGE_MAX_BYTES = 10 * MEGABYTE;
export const JUDGE_CLAUDE_IMAGE_MAX_BYTES = 3.75 * MEGABYTE;
/** One audio clip. */
export const JUDGE_AUDIO_MAX_BYTES = 15 * MEGABYTE;
/** Every file of one call: 27 MB as base64, inside the AI gateway's 32 MiB request limit. */
export const JUDGE_MEDIA_MAX_TOTAL_BYTES = 20 * MEGABYTE;

/** Files one judge call opens from storage or an address, read or not: each one costs time. */
export const JUDGE_MEDIA_MAX_OPENED = 16;
/** How long one judge call reads files for, all of them together. */
export const JUDGE_MEDIA_READ_TIMEOUT_MS = 30_000;

/** The image types every judge provider reads. */
export const JUDGE_IMAGE_MEDIA_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

/** What an image is counted as: the most Claude, GPT and Gemini bill for one at full size. */
export const JUDGE_IMAGE_TOKENS = 1_600;
/** What a second of audio is counted as: Gemini's rate, the dearest of the three. */
export const JUDGE_AUDIO_TOKENS_PER_SECOND = 32;
/** The bytes a second of audio takes when a clip's header does not say: 128 kbit/s. */
const AUDIO_BYTES_PER_SECOND = 16_000;

/** The largest image a model takes, by the provider that runs it. */
export function judgeImageMaxBytesOf(model: string | undefined): number {
  return /claude|anthropic/i.test(model ?? "")
    ? JUDGE_CLAUDE_IMAGE_MAX_BYTES
    : JUDGE_IMAGE_MAX_BYTES;
}

/** Why a file did not reach the judge. */
export type JudgeMediaLeftOut =
  | Readonly<{ why: "not_available" | "too_many" | "not_opened" | "cut" }>
  | Readonly<{ why: "too_large"; limitBytes: number }>
  | Readonly<{ why: "unreadable_type"; mediaType: string }>
  /** The judge reads text only, so the file was not opened. */
  | Readonly<{ why: "text_only"; model: string }>;

/** One file as read: sent as a part, or left out and why. */
export type JudgeMediaOutcome =
  | Readonly<{ kind: "sent"; type: "image" | "audio"; mediaType: string; bytes: Uint8Array }>
  | (Readonly<{ kind: "left_out" }> & JudgeMediaLeftOut);

const AUDIO_TYPE_NAMES: Readonly<Record<string, string>> = {
  "audio/wave": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-mp3": "audio/mpeg",
  "audio/mp3": "audio/mpeg",
};

function startsWith(bytes: Uint8Array, signature: readonly number[], at = 0): boolean {
  return signature.every((byte, index) => bytes[at + index] === byte);
}

const RIFF = [0x52, 0x49, 0x46, 0x46];

/**
 * A file's type as its own bytes say it, else as declared: a provider refuses an image whose
 * declared type is wrong, and a stored file may only say it is bytes.
 */
export function judgeMediaTypeOf({
  bytes,
  declared,
}: {
  bytes: Uint8Array;
  declared: string;
}): string {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWith(bytes, RIFF)) {
    if (startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
    if (startsWith(bytes, [0x57, 0x41, 0x56, 0x45], 8)) return "audio/wav";
  }
  if (startsWith(bytes, [0x49, 0x44, 0x33])) return "audio/mpeg";
  const type = declared.toLowerCase().split(";")[0]?.trim() || "application/octet-stream";
  // An image whose bytes are none of the types judges read is named as declared, and refused.
  return AUDIO_TYPE_NAMES[type] ?? type;
}

/** The seconds a clip lasts: from a WAV header's byte rate, else from its size. */
function audioSecondsOf(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isWav = startsWith(bytes, RIFF) && bytes.byteLength >= 44;
  const rate = isWav ? view.getUint32(28, true) : 0;
  return bytes.byteLength / (rate > 0 ? rate : AUDIO_BYTES_PER_SECOND);
}

/** The input tokens a call's files are counted as, so the text leaves room for them. */
function mediaTokensOf(outcomes: readonly JudgeMediaOutcome[]): number {
  return outcomes.reduce((sum, outcome) => {
    if (outcome.kind !== "sent") return sum;
    if (outcome.type === "image") return sum + JUDGE_IMAGE_TOKENS;
    return sum + Math.ceil(audioSecondsOf(outcome.bytes) * JUDGE_AUDIO_TOKENS_PER_SECOND);
  }, 0);
}

function megabytesOf(bytes: number): string {
  return `${Number((bytes / MEGABYTE).toFixed(2))} MB`;
}

/** A type as a file's sender names it, short enough and plain enough to print. */
const PRINTABLE_TYPE = /^[a-z]{1,20}\/[\w.+-]{1,60}$/;

/** Why a file was left out, to end "the file is ...". */
function reasonOf(left: JudgeMediaLeftOut): string {
  switch (left.why) {
    case "not_available":
      return "not available";
    case "too_many":
      return `over the limit of ${JUDGE_MEDIA_MAX_FILES} files or ${megabytesOf(JUDGE_MEDIA_MAX_TOTAL_BYTES)} a call`;
    case "not_opened":
      return `not opened: a judge opens up to ${JUDGE_MEDIA_MAX_OPENED} files a call, for up to ${JUDGE_MEDIA_READ_TIMEOUT_MS / 1_000} seconds`;
    case "cut":
      return "cut short in the trace";
    case "too_large":
      return `larger than the ${megabytesOf(left.limitBytes)} limit`;
    case "unreadable_type":
      return PRINTABLE_TYPE.test(left.mediaType)
        ? `of type ${left.mediaType}, which a judge cannot read`
        : "of a type a judge cannot read";
    case "text_only":
      return `not read by ${left.model}, which reads text only`;
  }
}

function nounOf(kind: string): string {
  return kind === "image" || kind === "audio" ? kind : "file";
}

/** The fields that hold files alone and had at least one of them sent. */
function readFieldsOf({
  found,
  outcomes,
}: {
  found: readonly FoundJudgeMedia[];
  outcomes: readonly JudgeMediaOutcome[];
}): ReadonlySet<string> {
  return new Set(
    found.flatMap(({ aloneIn }, index) => (outcomes[index]?.kind === "sent" ? aloneIn : [])),
  );
}

/** The skip of a run with a field that holds files alone, none of which could be read. */
export function judgeMediaSkipOf({
  found,
  outcomes,
}: {
  found: readonly FoundJudgeMedia[];
  outcomes: readonly JudgeMediaOutcome[];
}): { kind: "skip"; details: string; reason: EvaluatorFailureCause } | { kind: "readable" } {
  const read = readFieldsOf({ found, outcomes });
  for (const [index, file] of found.entries()) {
    const outcome = outcomes[index];
    const unread = file.aloneIn.find((field) => !read.has(field));
    if (unread === undefined) continue;
    if (outcome?.kind !== "left_out" || outcome.why === "too_many") continue;
    return {
      kind: "skip",
      details: `The ${unread} cannot be judged: its ${nounOf(file.kind)} is ${reasonOf(outcome)}`,
      reason: outcome.why === "too_large" ? "evaluator_input_too_large" : "evaluator_error",
    };
  }
  return { kind: "readable" };
}

/** What a judge call reads once its files are: the text, the parts, and what is recorded. */
export type JudgeMediaView = Readonly<{
  values: Record<string, unknown>;
  parts: readonly JudgeContentPart[];
  /** What the judge did not get, for the result details; empty when it got everything. */
  note: string;
  judgedOn: EvaluationJudgedOn;
  tokens: number;
}>;

function labelled({ value, labelOf }: { value: unknown; labelOf: (index: number) => string }) {
  if (typeof value === "string") return replaceMediaTokens({ text: value, labelOf });
  if (value === null || typeof value !== "object") return value;
  const text = JSON.stringify(value);
  const read: unknown = JSON.parse(
    replaceMediaTokens({ text, labelOf: (index) => JSON.stringify(labelOf(index)).slice(1, -1) }),
  );
  return read;
}

/** The units of a kind of file: one image, two audio clips. */
function countedOf({ noun, count }: { noun: string; count: number }): string {
  const unit = noun === "audio" ? "audio clip" : noun;
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function leftOutNoteOf(left: readonly { field: string; noun: string; reason: string }[]): string {
  if (left.length === 0) return "";
  const groups = new Map<string, { noun: string; where: string; count: number }>();
  for (const { field, noun, reason } of left) {
    const where = `in the ${field}, ${reason}`;
    const key = `${noun} ${where}`;
    groups.set(key, { noun, where, count: (groups.get(key)?.count ?? 0) + 1 });
  }
  const lines = [...groups.values()].map((group) => `${countedOf(group)} ${group.where}`);
  return `The judge did not get ${lines.join("; ")}.`;
}

/** What a call was judged on; audio wins over an image. */
function judgedOnOf({ image, audio }: { image: number; audio: number }): EvaluationJudgedOn {
  if (audio > 0) return "audio";
  return image > 0 ? "image" : "text";
}

/**
 * The content with each file's label in the text and its part beside it. With `deafModel`, a
 * model that reads no audio, the clips stay out and both the judge and the details are told.
 */
export function judgeMediaViewOf({
  scan,
  outcomes,
  deafModel,
}: {
  scan: JudgeMediaScan;
  outcomes: readonly JudgeMediaOutcome[];
  deafModel?: string | undefined;
}): JudgeMediaView {
  const labels: string[] = [];
  const parts: JudgeContentPart[] = [];
  const left: { field: string; noun: string; reason: string }[] = [];
  const sent: JudgeMediaOutcome[] = [];
  const counts = { image: 0, audio: 0 };
  let unheard = 0;
  for (const [index, file] of scan.found.entries()) {
    const outcome = outcomes[index] ?? { kind: "left_out", why: "not_available" };
    const { field } = file;
    if (outcome.kind === "left_out") {
      const noun = nounOf(file.kind);
      const reason = reasonOf(outcome);
      labels.push(`[${noun} not sent to the judge: ${reason}]`);
      left.push({ field, noun, reason });
      continue;
    }
    if (outcome.type === "audio" && deafModel !== undefined) {
      labels.push("[audio not sent to the judge: the model does not read audio]");
      unheard += 1;
      continue;
    }
    counts[outcome.type] += 1;
    const label = `[${outcome.type} ${counts[outcome.type]}]`;
    labels.push(label);
    sent.push(outcome);
    const data = Buffer.from(outcome.bytes).toString("base64");
    parts.push(
      { type: "text", text: `${label} in the ${field}:` },
      { type: outcome.type, data, mediaType: outcome.mediaType },
    );
  }
  const deafNote = unheard
    ? `"${deafModel}" does not read audio input, so the judge read the text and not ${countedOf({ noun: "audio", count: unheard })}.`
    : "";
  return {
    values: Object.fromEntries(
      Object.entries(scan.values).map(([name, value]) => [
        name,
        labelled({ value, labelOf: (index) => labels[index] ?? "" }),
      ]),
    ),
    parts,
    note: [deafNote, leftOutNoteOf(left)].filter(Boolean).join(" "),
    judgedOn: judgedOnOf(counts),
    tokens: mediaTokensOf(sent),
  };
}

/** The files of one judge call and what reading each one gave. */
export type JudgeMediaRead = Readonly<{
  scan: JudgeMediaScan;
  outcomes: readonly JudgeMediaOutcome[];
}>;

/**
 * The model that refused a call for its audio alone, where every clip has text beside it: the
 * judge is asked again without the clips. Any other refusal stands.
 */
export function deafJudgeModelOf({
  error,
  scan: { found },
  outcomes,
}: JudgeMediaRead & { error: unknown }): { kind: "deaf"; model: string } | { kind: "hears" } {
  if (!ModelInputUnsupportedError.is(error)) return { kind: "hears" };
  const { model, kinds } = unsupportedInputSchema.parse(error.meta);
  const isAudioAlone = kinds.every((kind) => kind === "audio");
  return isAudioAlone && hasTextForAudio({ found, outcomes })
    ? { kind: "deaf", model }
    : { kind: "hears" };
}

/** Whether every clip the call carries has text beside it, so a deaf model can still judge. */
function hasTextForAudio({
  found,
  outcomes,
}: {
  found: readonly FoundJudgeMedia[];
  outcomes: readonly JudgeMediaOutcome[];
}): boolean {
  return found.every((file, index) => {
    const outcome = outcomes[index];
    return outcome?.kind !== "sent" || outcome.type !== "audio" || file.aloneIn.length === 0;
  });
}
