import type { StreamRestorer } from "./restore";
/**
 * Vercel AI SDK middleware for `wrapLanguageModel`: the prompt is redacted
 * before the provider sees it, and tool call inputs and text are restored in
 * the answer, streamed or not. Typed structurally so it works without a hard
 * dependency on `ai` or `@ai-sdk/provider`.
 */
import { jsonTextSlots, PiiSession, type PiiSessionOptions, type TextSlot } from "./session";

type AnyRecord = Record<string, any>;

/** Slots for a field: text as is, JSON text and structured values token by token. */
const jsonSlots = (holder: AnyRecord, key: string): TextSlot[] => {
  const value = holder[key];
  if (value === undefined || value === null) return [];
  if (typeof value === "string") return jsonTextSlots(value, (next) => (holder[key] = next));
  return jsonTextSlots(JSON.stringify(value), (next) => (holder[key] = JSON.parse(next)));
};

/** The string fields of an AI SDK prompt that may carry personal data. */
export const promptSlots = (prompt: AnyRecord[]): TextSlot[] => {
  const slots: TextSlot[] = [];
  const push = (more: TextSlot[]) => slots.push(...more);
  for (const message of prompt) {
    if (typeof message.content === "string") {
      push(jsonSlots(message, "content"));
      continue;
    }
    for (const part of (message.content ?? []) as AnyRecord[]) {
      switch (part?.type) {
        case "text":
        case "reasoning":
          push(jsonSlots(part, "text"));
          break;
        case "tool-call":
          push(jsonSlots(part, "input"));
          break;
        case "tool-result": {
          const output = part.output as AnyRecord | undefined;
          if (output && "value" in output) push(jsonSlots(output, "value"));
          else push(jsonSlots(part, "result"));
          break;
        }
      }
    }
  }
  return slots;
};

const restoreContent = (
  content: AnyRecord[] | undefined,
  session: PiiSession,
  mappingId: string | undefined,
): void => {
  for (const part of content ?? []) {
    if ((part.type === "text" || part.type === "reasoning") && typeof part.text === "string") {
      const raw = part.text;
      part.text = session.restore(raw, { mappingId });
      session.remember(part.text, raw);
    } else if (part.type === "tool-call" && part.input !== undefined) {
      part.input = session.restore(part.input, { mappingId });
    }
  }
};

const restoreStream = (
  stream: ReadableStream<AnyRecord>,
  session: PiiSession,
  mappingId: string | undefined,
): ReadableStream<AnyRecord> => {
  const text = new Map<string, StreamRestorer>();
  const toolInput = new Map<string, StreamRestorer>();
  const restorerFor = (store: Map<string, StreamRestorer>, id: string, json: boolean) => {
    let restorer = store.get(id);
    if (!restorer) {
      restorer = session.streamRestorer({ json, mappingId });
      store.set(id, restorer);
    }
    return restorer;
  };
  const deltaKey = (part: AnyRecord) => ("delta" in part ? "delta" : "textDelta");

  return stream.pipeThrough(
    new TransformStream<AnyRecord, AnyRecord>({
      transform(part, controller) {
        switch (part.type) {
          case "text-delta":
          case "reasoning-delta": {
            const key = deltaKey(part);
            const restored = restorerFor(text, `${part.type}:${part.id ?? ""}`, false).push(
              part[key] ?? "",
            );
            if (restored) controller.enqueue({ ...part, [key]: restored });
            return;
          }
          case "text-end":
          case "reasoning-end": {
            const kind = part.type === "text-end" ? "text-delta" : "reasoning-delta";
            const held = text.get(`${kind}:${part.id ?? ""}`)?.flush();
            if (held) controller.enqueue({ type: kind, id: part.id, delta: held });
            controller.enqueue(part);
            return;
          }
          case "tool-input-delta": {
            const restored = restorerFor(toolInput, part.id ?? "", true).push(part.delta ?? "");
            if (restored) controller.enqueue({ ...part, delta: restored });
            return;
          }
          case "tool-input-end": {
            const held = toolInput.get(part.id ?? "")?.flush();
            if (held) controller.enqueue({ type: "tool-input-delta", id: part.id, delta: held });
            controller.enqueue(part);
            return;
          }
          case "tool-call":
            controller.enqueue({ ...part, input: session.restore(part.input, { mappingId }) });
            return;
          default:
            controller.enqueue(part);
        }
      },
      flush(controller) {
        for (const [key, restorer] of text) {
          const held = restorer.flush();
          const separator = key.indexOf(":");
          const type = key.slice(0, separator);
          const id = key.slice(separator + 1);
          if (held) controller.enqueue({ type, id, delta: held });
        }
      },
    }),
  );
};

export interface PiiMiddlewareOptions extends PiiSessionOptions {
  /** Share a session across models, or keep it per conversation. */
  session?: PiiSession;
}

/**
 * Middleware for the Vercel AI SDK's `wrapLanguageModel`.
 *
 * ```ts
 * const model = wrapLanguageModel({
 *   model: openai("gpt-5-mini"),
 *   middleware: pii.piiMiddleware(),
 * });
 * ```
 *
 * One middleware keeps one mapping. Create it per conversation, or pass the
 * conversation's `session`, to keep conversations apart.
 */
export const piiMiddleware = (options: PiiMiddlewareOptions = {}) => {
  const session = options.session ?? new PiiSession(options);
  return {
    specificationVersion: "v3" as const,
    piiSession: session,
    transformParams: async ({ params }: { params: any }) => {
      const prompt = structuredClone(params.prompt ?? []) as AnyRecord[];
      await session.redactSlots(promptSlots(prompt));
      return { ...params, prompt };
    },
    wrapGenerate: async ({ doGenerate }: { doGenerate: () => PromiseLike<any> }) => {
      const mappingId = session.mappingId;
      const result = await doGenerate();
      restoreContent(result.content, session, mappingId);
      return result;
    },
    wrapStream: async ({ doStream }: { doStream: () => PromiseLike<any> }) => {
      const mappingId = session.mappingId;
      const result = await doStream();
      return { ...result, stream: restoreStream(result.stream, session, mappingId) };
    },
  };
};
