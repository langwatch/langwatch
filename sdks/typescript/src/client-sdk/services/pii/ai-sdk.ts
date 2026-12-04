/**
 * Vercel AI SDK middleware for `wrapLanguageModel`: the prompt is redacted before the provider
 * sees it, and tool call inputs and text are restored in the answer, streamed or not. Typed
 * structurally so it needs no dependency on `ai` or `@ai-sdk/provider`.
 */
import { isRecord, type JsonRecord, records, StreamRestorers } from "./json-record";
import { jsonTextSlots, PiiSession, type PiiSessionOptions, type TextSlot } from "./session";

/** Slots for a field: text as is, JSON text and structured values token by token. */
const jsonSlots = (holder: JsonRecord, key: string): TextSlot[] => {
  const value = holder[key];
  if (value === undefined || value === null) return [];
  if (typeof value === "string") return jsonTextSlots(value, (next) => (holder[key] = next));
  return jsonTextSlots(JSON.stringify(value), (next) => (holder[key] = JSON.parse(next)));
};

const partSlots = (part: JsonRecord): TextSlot[] => {
  switch (part.type) {
    case "text":
    case "reasoning":
      return jsonSlots(part, "text");
    case "tool-call":
      return jsonSlots(part, "input");
    case "tool-result":
      return isRecord(part.output) && "value" in part.output
        ? jsonSlots(part.output, "value")
        : jsonSlots(part, "result");
    default:
      return [];
  }
};

/** The string fields of an AI SDK prompt that may carry personal data. */
export const promptSlots = (prompt: JsonRecord[]): TextSlot[] =>
  prompt.flatMap((message) =>
    typeof message.content === "string"
      ? jsonSlots(message, "content")
      : records(message.content).flatMap(partSlots),
  );

type Restore = { session: PiiSession; mappingId: string | undefined };

const restoreContent = (content: unknown, { session, mappingId }: Restore): void => {
  for (const part of records(content)) {
    if ((part.type === "text" || part.type === "reasoning") && typeof part.text === "string") {
      const raw = part.text;
      const restored = session.restore(raw, { mappingId });
      part.text = restored;
      session.remember(restored, raw);
    } else if (part.type === "tool-call" && part.input !== undefined) {
      part.input = session.restore(part.input, { mappingId });
    }
  }
};

type Enqueue = (part: JsonRecord) => void;

const idOf = (part: JsonRecord): string => (typeof part.id === "string" ? part.id : "");
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

type Handler = (part: JsonRecord, enqueue: Enqueue) => void;

const textDelta =
  (text: StreamRestorers): Handler =>
  (part, enqueue) => {
    const key = "delta" in part ? "delta" : "textDelta";
    const restored = text.for(`${String(part.type)}:${idOf(part)}`).push(textOf(part[key]));
    if (restored) enqueue({ ...part, [key]: restored });
  };

const textEnd =
  (text: StreamRestorers): Handler =>
  (part, enqueue) => {
    const kind = part.type === "text-end" ? "text-delta" : "reasoning-delta";
    const held = text.flush(`${kind}:${idOf(part)}`);
    if (held) enqueue({ type: kind, id: part.id, delta: held });
    enqueue(part);
  };

/** Text still held at the end of the stream, as one delta per text part. */
const flushText = (text: StreamRestorers, enqueue: Enqueue): void => {
  for (const [key, held] of text.flushAll()) {
    if (!held) continue;
    const separator = key.indexOf(":");
    enqueue({ type: key.slice(0, separator), id: key.slice(separator + 1), delta: held });
  }
};

/** One handler per stream part type that carries text; other parts pass through. */
const streamPartHandlers = ({ session, mappingId }: Restore) => {
  const text = new StreamRestorers(() => session.streamRestorer({ json: false, mappingId }));
  const toolInput = new StreamRestorers(() => session.streamRestorer({ json: true, mappingId }));
  const handlers: Record<string, Handler> = {
    "text-delta": textDelta(text),
    "reasoning-delta": textDelta(text),
    "text-end": textEnd(text),
    "reasoning-end": textEnd(text),
    "tool-input-delta": (part, enqueue) => {
      const restored = toolInput.for(idOf(part)).push(textOf(part.delta));
      if (restored) enqueue({ ...part, delta: restored });
    },
    "tool-input-end": (part, enqueue) => {
      const held = toolInput.flush(idOf(part));
      if (held) enqueue({ type: "tool-input-delta", id: part.id, delta: held });
      enqueue(part);
    },
    "tool-call": (part, enqueue) =>
      enqueue({ ...part, input: session.restore(part.input, { mappingId }) }),
  };
  return { handlers, flushText: (enqueue: Enqueue) => flushText(text, enqueue) };
};

const restoreStream = <P>(stream: ReadableStream<P>, context: Restore): ReadableStream<P> => {
  const { handlers, flushText } = streamPartHandlers(context);
  return stream.pipeThrough(
    new TransformStream<P, P>({
      transform(part, controller) {
        const enqueue: Enqueue = (next) => controller.enqueue(next as P);
        const handler = isRecord(part) ? handlers[String(part.type)] : undefined;
        if (handler && isRecord(part)) handler(part, enqueue);
        else controller.enqueue(part);
      },
      flush(controller) {
        flushText((next) => controller.enqueue(next as P));
      },
    }),
  );
};

export interface PiiMiddlewareOptions extends PiiSessionOptions {
  /** Share a session across models, or keep it per conversation. */
  session?: PiiSession;
}

/**
 * Middleware for `wrapLanguageModel({ model, middleware: pii.piiMiddleware() })`. One middleware
 * keeps one mapping: create it per conversation, or pass the conversation's `session`.
 */
export const piiMiddleware = (options: PiiMiddlewareOptions = {}) => {
  const session = options.session ?? new PiiSession(options);
  return {
    specificationVersion: "v3" as const,
    piiSession: session,
    transformParams: async <P extends { prompt?: unknown }>({ params }: { params: P }) => {
      const prompt = structuredClone(records(params.prompt));
      await session.redactSlots(promptSlots(prompt));
      return { ...params, prompt } as P;
    },
    wrapGenerate: async <R extends { content?: unknown }>({
      doGenerate,
    }: {
      doGenerate: () => PromiseLike<R>;
    }) => {
      const mappingId = session.mappingId;
      const result = await doGenerate();
      restoreContent(result.content, { session, mappingId });
      return result;
    },
    wrapStream: async <R extends { stream: ReadableStream<unknown> }>({
      doStream,
    }: {
      doStream: () => PromiseLike<R>;
    }) => {
      const mappingId = session.mappingId;
      const result = await doStream();
      return { ...result, stream: restoreStream(result.stream, { session, mappingId }) } as R;
    },
  };
};
