/**
 * Finds the images and audio in what an LLM judge is asked to read (ADR-238 decision 9): a value
 * that is one file, a content part inside a message, or a stored file named in a readable trace.
 * Each one leaves a token in the text, which its label replaces once the file is read.
 * @see modules/evaluation/specs/judge-media.feature
 */
import { convertTo } from "@langwatch/dataset-contract";
import { parseStoredObjectFileReference } from "@langwatch/stored-object-contract";
import {
  convertMediaPartToMediaData,
  isMediaPartRole,
  MAX_MEDIA_WALK_DEPTH,
  type MediaPartData,
  type MediaPartRole,
  type Trace,
} from "@langwatch/trace-contract";

import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** What a file is, as far as its address or its part says; a stored one is `unknown` until read. */
export type JudgeMediaKind = "image" | "audio" | "file" | "unknown";

/** Where a file's bytes are. `cut` is base64 the trace holds only the start of. */
export type JudgeMediaSource =
  | Readonly<{ type: "data"; mediaType: string; base64: string }>
  | Readonly<{ type: "stored"; projectId: string | undefined; id: string }>
  | Readonly<{ type: "url"; url: string }>
  | Readonly<{ type: "cut" }>;

/** One file in the content, before it is read. */
export type JudgeMediaFile = Readonly<{ kind: JudgeMediaKind; source: JudgeMediaSource }>;

/** A file and the field it was found in. */
export type FoundJudgeMedia = JudgeMediaFile & {
  readonly field: string;
  /** The fields that hold files and nothing else: without one of them there is nothing to judge. */
  readonly aloneIn: readonly string[];
};

/** The fields as the judge reads them, with a token where each file was. */
export type JudgeMediaScan = Readonly<{
  values: Record<string, unknown>;
  found: readonly FoundJudgeMedia[];
}>;

/** The files of a trace's own input and output, beside the text its capture kept. */
export type JudgeTraceMedia = Readonly<
  Partial<
    Record<"input" | "output", Readonly<{ text: string; files: readonly JudgeMediaFile[] }>>
  > & {
    /** The captured text of each field changed since: its side's files stay with it. */
    capturedAs?: Readonly<Record<string, string>> | undefined;
  }
>;

const TOKEN_OPEN = "\uE000";
const TOKEN_CLOSE = "\uE001";
const TOKEN = /\uE000(\d+)\uE001/g;

/** The scanned text with each file's token replaced. */
export function replaceMediaTokens({
  text,
  labelOf,
}: {
  text: string;
  labelOf: (index: number) => string;
}): string {
  return text.replace(TOKEN, (_whole, index: string) => labelOf(Number(index)));
}

const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|bmp|svg|tiff)$/i;
const AUDIO_PATH = /\.(?:wav|mp3|m4a|ogg|oga|flac|aac|webm)$/i;
const MARKDOWN_IMAGE = /^!\[[^\]]*\]\((.+)\)$/s;
const DATA_URI = /^data:([\w.+-]+\/[\w.+-]+)((?:;[^;,]+)*);base64,([A-Za-z0-9+/=\s]+)$/;
const FILE_CHARACTERS = "[^\\s\"'\\\\)<>\\],]*";
/** A stored file, base64 media, or an `image_url` part, inside text that is not one JSON value. */
const EMBEDDED = new RegExp(
  [
    `(?<![\\w.:/-])/api/files/[\\w-]+(?:/[\\w-]+)?(?:[/?]${FILE_CHARACTERS})?`,
    "data:(?:image|audio)/[\\w.+-]+(?:;[\\w=.%+-]+)*;base64,[A-Za-z0-9+/]+={0,2}",
    '(?<="image_url"\\s*:\\s*(?:\\{\\s*"url"\\s*:\\s*)?")https?://[^"\\\\]+(?=")',
  ].join("|"),
  "g",
);
const MEDIA_HINT = /;base64,|image|audio|\/api\/files\//;
/** Keys whose text names or shapes a part and never says anything a judge would read. */
const LABEL_KEYS: ReadonlySet<string> = new Set([
  "type",
  "role",
  "id",
  "format",
  "name",
  "detail",
  "mimeType",
  "mime_type",
  "mediaType",
  "media_type",
]);

function kindOfMediaType(mediaType: string | undefined): JudgeMediaKind {
  if (!mediaType || mediaType === "application/octet-stream") return "unknown";
  if (mediaType.startsWith("image/")) return "image";
  return mediaType.startsWith("audio/") ? "audio" : "file";
}

type SourceReading =
  | { kind: "source"; source: JudgeMediaSource; mediaType?: string | undefined }
  | { kind: "none" };

/** Where an address says its bytes are; none for text that is no address. */
function sourceOf(address: string): SourceReading {
  const text = address.trim();
  const data = DATA_URI.exec(text);
  if (data) {
    const [, type = "", , payload = ""] = data;
    const mediaType = type.toLowerCase();
    const base64 = payload.replace(/\s+/g, "");
    if (base64.length % 4 !== 0) return { kind: "source", source: { type: "cut" }, mediaType };
    return { kind: "source", source: { type: "data", mediaType, base64 }, mediaType };
  }
  if (text.startsWith("/api/files/") && !/\s|\.\./.test(text)) {
    const reference = parseStoredObjectFileReference(text);
    if (!reference) return { kind: "none" };
    const { projectId, storedObjectId: id } = reference;
    return { kind: "source", source: { type: "stored", projectId, id } };
  }
  const isPublic = /^https?:\/\/\S+$/i.test(text) && URL.canParse(text);
  if (isPublic) {
    return { kind: "source", source: { type: "url", url: text } };
  }
  return { kind: "none" };
}

type FileReading = { kind: "file"; file: JudgeMediaFile } | { kind: "text" };

type PartBytes = Readonly<Partial<Record<"address" | "inline" | "mediaType", string | undefined>>>;

/** Where a content part keeps its bytes: at an address, or in the part itself. */
function bytesOfPart(media: MediaPartData): PartBytes {
  if (media.type === "binary") {
    return { address: media.url, inline: media.data, mediaType: media.mimeType };
  }
  const { type, value, mimeType: mediaType } = media.source;
  return type === "url" ? { address: value, mediaType } : { inline: value, mediaType };
}

/** The file a content part carries; text when it is no media part or names no bytes. */
function fileOfPart(media: MediaPartData | null): FileReading {
  if (!media) return { kind: "text" };
  const { address, inline, mediaType } = bytesOfPart(media);
  const named = media.type === "image" || media.type === "audio" ? media.type : undefined;
  if (inline !== undefined) {
    const type = mediaType ?? "application/octet-stream";
    const source: JudgeMediaSource = { type: "data", mediaType: type, base64: inline };
    return { kind: "file", file: { kind: named ?? kindOfMediaType(type), source } };
  }
  const read = address === undefined ? ({ kind: "none" } as const) : sourceOf(address);
  if (read.kind === "none") return { kind: "text" };
  const kind = named ?? kindOfMediaType(read.mediaType ?? mediaType);
  return {
    kind: "file",
    file: { kind: media.type === "video" ? "file" : kind, source: read.source },
  };
}

/** An address's last segment without its `;` parameters, which are no part of the file's name. */
function fileNameOf(pathname: string): string {
  const segment = pathname.slice(pathname.lastIndexOf("/") + 1);
  const parameters = segment.indexOf(";");
  return parameters === -1 ? segment : segment.slice(0, parameters);
}

/** A value that is one file and nothing else: langevals' rule for an image, and audio's twin. */
function fileOfWholeText(value: string): FileReading {
  const text = value.trim();
  const address = (MARKDOWN_IMAGE.exec(text)?.[1] ?? text).trim();
  const read = sourceOf(address);
  if (read.kind === "none") return { kind: "text" };
  if (read.source.type === "url") {
    const pathname = fileNameOf(new URL(read.source.url).pathname);
    const { source } = read;
    if (IMAGE_PATH.test(pathname)) return { kind: "file", file: { kind: "image", source } };
    if (AUDIO_PATH.test(pathname)) return { kind: "file", file: { kind: "audio", source } };
    return { kind: "text" };
  }
  return { kind: "file", file: { kind: kindOfMediaType(read.mediaType), source: read.source } };
}

/** One file by its bytes' address, so a repeat is sent once. */
function keyOf({ source }: JudgeMediaFile): string {
  if (source.type === "data") return `data:${source.base64}`;
  if (source.type === "stored") return `stored:${source.projectId ?? ""}:${source.id}`;
  return source.type === "url" ? `url:${source.url}` : "cut";
}

/** What a walk hands each file it meets; it answers the text that stands for it. */
type Visit = (file: JudgeMediaFile, at: { role?: MediaPartRole; message: number }) => string;

type Walk = Readonly<{
  visit: Visit;
  depth: number;
  role?: MediaPartRole;
  /** Which chat message the value is in, counted in reading order. */
  message: number;
  /** Told of every text that is not a file. */
  onText: (text: string) => void;
  onMessage: (role: MediaPartRole) => number;
}>;

/** The value of a text that is one JSON object or list. */
function jsonOf(text: string): { kind: "json"; value: unknown } | { kind: "text" } {
  if (!/^\s*[[{]/.test(text)) return { kind: "text" };
  try {
    return { kind: "json", value: JSON.parse(text.trim()) };
  } catch {
    return { kind: "text" };
  }
}

type JsonWalk = Readonly<{ walk: Walk; text: string; value: unknown }>;

/** JSON text with its files taken out, or the text as it was sent when it holds none. */
function walkJson({
  walk,
  text,
  value,
}: JsonWalk): { kind: "json"; text: string } | { kind: "text" } {
  const met: Parameters<Visit>[] = [];
  const visit: Visit = (...file) => `${TOKEN_OPEN}${met.push(file) - 1}${TOKEN_CLOSE}`;
  const read = walkValue({ walk: { ...walk, visit, depth: walk.depth + 1 }, value });
  // Written again, a long number or a repeated key would not read as it was sent.
  if (met.length === 0) return { kind: "json", text };
  const written = jsonTextOf(read);
  if (written.kind === "text") return written;
  // A file counts as found only once the text it was in could be written.
  const withFiles = written.text.replace(TOKEN, (token, index: string) => {
    const file = met[Number(index)];
    return file ? walk.visit(...file) : token;
  });
  return { kind: "json", text: withFiles };
}

/** A value as JSON text; one nested deeper than the stack goes is read as plain text. */
function jsonTextOf(value: unknown): { kind: "json"; text: string } | { kind: "text" } {
  try {
    return { kind: "json", text: JSON.stringify(value) };
  } catch {
    return { kind: "text" };
  }
}

function walkText({ walk, text }: { walk: Walk; text: string }): string {
  const at = { ...(walk.role ? { role: walk.role } : {}), message: walk.message };
  const read = sourceOf(text);
  if (read.kind === "source" && read.source.type !== "url") {
    return walk.visit({ kind: kindOfMediaType(read.mediaType), source: read.source }, at);
  }
  if (!MEDIA_HINT.test(text)) {
    walk.onText(text);
    return text;
  }
  const json = jsonOf(text);
  if (json.kind === "json") {
    const walked = walkJson({ walk, text, value: json.value });
    if (walked.kind === "json") return walked.text;
  }
  const replaced = text.replace(EMBEDDED, (match: string, ...rest: unknown[]) => {
    const found = sourceOf(match);
    if (found.kind === "none") return match;
    const whole = rest.at(-1) as string;
    const next = whole[(rest.at(-2) as number) + match.length] ?? " ";
    // Base64 that runs into anything but its closing quote or a space was cut by a renderer.
    const isCut = found.source.type === "data" && !/[\s"'\\)<\]}]/.test(next);
    const source: JudgeMediaSource = isCut ? { type: "cut" } : found.source;
    const kind = found.source.type === "url" ? "image" : kindOfMediaType(found.mediaType);
    return walk.visit({ kind, source }, at);
  });
  walk.onText(replaced);
  return replaced;
}

function walkValue({ walk, value }: { walk: Walk; value: unknown }): unknown {
  if (value === null || value === undefined || walk.depth > MAX_MEDIA_WALK_DEPTH) return value;
  if (typeof value === "string") return walkText({ walk, text: value });
  const deeper = { ...walk, depth: walk.depth + 1 };
  if (Array.isArray(value)) return value.map((item) => walkValue({ walk: deeper, value: item }));
  if (typeof value !== "object") {
    walk.onText(JSON.stringify(value) ?? "");
    return value;
  }
  const file = fileOfPart(convertMediaPartToMediaData(value));
  if (file.kind === "file") {
    return walk.visit(file.file, {
      ...(walk.role ? { role: walk.role } : {}),
      message: walk.message,
    });
  }
  const { role } = value as { role?: unknown };
  const nested = isMediaPartRole(role)
    ? { ...deeper, role, message: walk.onMessage(role) }
    : deeper;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const inner = LABEL_KEYS.has(key) ? { ...nested, onText: () => undefined } : nested;
      return [key, walkValue({ walk: inner, value: item })];
    }),
  );
}

const NO_MESSAGES = () => 0;

/** The files found so far: one entry per file, however often the content names it. */
type FoundFiles = Readonly<{ found: FoundJudgeMedia[]; indexOf: Map<string, number> }>;

/** The token that stands for a file in the text; a file met before keeps its token. */
function tokenOf({
  files: { found, indexOf },
  file,
  field,
}: {
  files: FoundFiles;
  file: JudgeMediaFile;
  field: string;
}): string {
  const key = keyOf(file);
  const known = file.source.type === "cut" ? undefined : indexOf.get(key);
  const index = known ?? found.length;
  if (known === undefined) {
    found.push({ ...file, field, aloneIn: [] });
    indexOf.set(key, index);
  }
  return `${TOKEN_OPEN}${index}${TOKEN_CLOSE}`;
}

/** Marks the files of a field that holds nothing else; a file met before is named by it. */
function markAlone({
  files: { found },
  field,
  scanned,
}: {
  files: FoundFiles;
  field: string;
  scanned: unknown;
}): void {
  const text = typeof scanned === "string" ? scanned : (JSON.stringify(scanned) ?? "");
  for (const [, index] of text.matchAll(TOKEN)) {
    const entry = found[Number(index)];
    if (!entry || entry.aloneIn.includes(field)) continue;
    found[Number(index)] = {
      ...entry,
      field: entry.aloneIn[0] ?? field,
      aloneIn: [...entry.aloneIn, field],
    };
  }
}

type FieldValue = { files: FoundFiles; field: string; value: unknown };

/** A value with its files taken out, and whether any text is left beside them. */
function scanValue({ files, field, value }: FieldValue): { scanned: unknown; hasText: boolean } {
  if (typeof value === "string") {
    const whole = fileOfWholeText(value);
    if (whole.kind === "file") {
      return { scanned: tokenOf({ files, file: whole.file, field }), hasText: false };
    }
  }
  let hasText = false;
  const scanned = walkValue({
    value,
    walk: {
      visit: (file) => tokenOf({ files, file, field }),
      depth: 0,
      message: 0,
      onText: (text) => {
        if (text.replace(TOKEN, "").trim()) hasText = true;
      },
      onMessage: NO_MESSAGES,
    },
  });
  return { scanned, hasText };
}

function scanField({ files, field, value }: FieldValue): unknown {
  const { scanned, hasText } = scanValue({ files, field, value });
  if (!hasText) markAlone({ files, field, scanned });
  return scanned;
}

/** The contexts as the judge lists them, with the parts of a chunk read before its text is. */
function scanContexts({ files, field, value }: FieldValue): unknown {
  const decoded = convertTo(value, "array");
  if (!Array.isArray(decoded)) return value;
  const items = decoded.map((item: unknown) => scanValue({ files, field, value: item }).scanned);
  const read = (toLangevalsContexts(items) ?? []).map((text) =>
    scanValue({ files, field, value: text }),
  );
  const scanned = read.map((context) => context.scanned);
  if (!read.some(({ hasText }) => hasText)) markAlone({ files, field, scanned });
  return scanned;
}

/**
 * The files of the side a field's text was captured from. An `input` or `output` that holds its
 * own side's text has that side's files, though both sides may say the same.
 */
function capturedFilesOf({
  field,
  text,
  traceMedia,
}: {
  field: string;
  text: string;
  traceMedia: JudgeTraceMedia;
}): readonly JudgeMediaFile[] {
  if (field === "input" || field === "output") {
    const own = traceMedia[field];
    if (own?.text === text) return own.files;
  }
  if (text === "") return [];
  return [traceMedia.input, traceMedia.output].flatMap((side) =>
    side?.text === text ? side.files : [],
  );
}

/** The trace's own files that go with a field: those of the side its text was captured from. */
export function traceFilesOf({
  field,
  value,
  traceMedia,
}: {
  field: string;
  value: unknown;
  traceMedia: JudgeTraceMedia;
}): readonly JudgeMediaFile[] {
  const { capturedAs } = traceMedia;
  const source = capturedAs && Object.hasOwn(capturedAs, field) ? capturedAs[field] : undefined;
  const text = typeof value === "string" ? value : "";
  return capturedFilesOf({ field, text: source ?? text, traceMedia });
}

/** The captured text with the trace's own files after it, for a field that is that text. */
function withTraceFiles({
  files,
  field,
  value,
  scanned,
  traceMedia,
}: {
  files: FoundFiles;
  field: string;
  value: unknown;
  scanned: unknown;
  traceMedia: JudgeTraceMedia | undefined;
}): unknown {
  if (!traceMedia) return scanned;
  const text = typeof value === "string" ? value : "";
  const captured = traceFilesOf({ field, value, traceMedia });
  if (captured.length === 0) return scanned;
  // A file another field also holds is sent once and labelled in both.
  const present = typeof scanned === "string" ? scanned : (JSON.stringify(scanned) ?? "");
  const missing = captured
    .map((file) => tokenOf({ files, file, field }))
    .filter((token) => !present.includes(token));
  if (missing.length === 0) return scanned;
  const tokens = [...new Set(missing)].join("\n");
  if (text.trim() === "") {
    markAlone({ files, field, scanned: tokens });
    return tokens;
  }
  return typeof scanned === "string" ? `${scanned}\n${tokens}` : tokens;
}

/** The named fields with their files taken out, in the order they are named. */
export function judgeMediaScanOf({
  data,
  names,
  traceMedia,
}: {
  data: Readonly<Record<string, unknown>>;
  /** The fields the judge reads, first the ones it is sent first. */
  names: readonly string[];
  traceMedia?: JudgeTraceMedia | undefined;
}): JudgeMediaScan {
  const files: FoundFiles = { found: [], indexOf: new Map() };
  const values: Record<string, unknown> = {};
  for (const field of new Set(names)) {
    if (!Object.hasOwn(data, field)) continue;
    const value = data[field];
    const scan = field === "contexts" ? scanContexts : scanField;
    const scanned = scan({ files, field, value });
    values[field] = withTraceFiles({ files, field, value, scanned, traceMedia });
  }
  if (files.found.length === 0) return { values: {}, found: [] };
  return { values, found: files.found };
}

type FileAt = { file: JudgeMediaFile; role?: MediaPartRole; message: number };

/** The files of one span value, with the chat message each was in and the last user message. */
function filesOf(value: unknown): { files: FileAt[]; lastUserMessage: number } {
  const files: FileAt[] = [];
  let messages = 0;
  let lastUserMessage = 0;
  walkValue({
    value,
    walk: {
      visit: (file, at) => {
        files.push({ file, ...at });
        return "";
      },
      depth: 0,
      message: 0,
      onText: () => undefined,
      onMessage: (role) => {
        messages += 1;
        if (role === "user") lastUserMessage = messages;
        return messages;
      },
    },
  });
  return { files, lastUserMessage };
}

/** What was asked: the files of the last user message and what followed it, never a reply's. */
function askedFilesOf(value: unknown): JudgeMediaFile[] {
  const { files, lastUserMessage } = filesOf(value);
  return files.flatMap(({ file, role, message }) =>
    role === "assistant" || role === "system" || message < lastUserMessage ? [] : [file],
  );
}

/** What was answered: the files of the reply. */
function answeredFilesOf(value: unknown): JudgeMediaFile[] {
  return filesOf(value).files.flatMap(({ file, role }) =>
    role === undefined || role === "assistant" ? [file] : [],
  );
}

const JUDGING_SPANS: ReadonlySet<string> = new Set(["evaluation", "guardrail"]);

/**
 * The files of a trace's input and output, which its captured text leaves out: those of the root
 * span, else of the first model call that was given one and of the last that answered one.
 */
export function judgeTraceMediaOf(
  trace: Pick<Trace, "spans" | "input" | "output">,
): JudgeTraceMedia {
  const spans = (trace.spans ?? [])
    .filter((span) => !JUDGING_SPANS.has(span.type))
    .toSorted((a, b) => a.timestamps.started_at - b.timestamps.started_at);
  const roots = spans.filter((span) => !span.parent_id);
  const models = spans.filter((span) => span.parent_id && span.type === "llm");
  const asked = [...roots, ...models]
    .map((span) => askedFilesOf(span.input?.value))
    .find((files) => files.length > 0);
  const answered = [...roots, ...models.toReversed()]
    .map((span) => answeredFilesOf(span.output?.value))
    .find((files) => files.length > 0);
  if (!asked && !answered) return {};
  return {
    input: { text: trace.input?.value ?? "", files: asked ?? [] },
    output: { text: trace.output?.value ?? "", files: answered ?? [] },
  };
}
