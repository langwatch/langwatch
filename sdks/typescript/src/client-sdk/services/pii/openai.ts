/**
 * Redact-and-restore around an OpenAI client's chat completions (`create`, `parse`, streams).
 * Deny by default: any other method or resource throws `PiiUncoveredEndpointError`; only
 * `models` and plain values such as `apiKey` or `baseURL` pass through.
 */
import { isRecord, type JsonRecord, records, StreamRestorers } from "./json-record";
import type { StreamRestorer } from "./restore";
import { jsonTextSlots, PiiSession, type PiiSessionOptions, type TextSlot } from "./session";

const contentSlots = (message: JsonRecord): TextSlot[] => {
  if (typeof message.content === "string") {
    return message.content
      ? [{ text: message.content, set: (value) => (message.content = value) }]
      : [];
  }
  return records(message.content).flatMap((part) =>
    part.type === "text" && typeof part.text === "string" && part.text
      ? [{ text: part.text, set: (value: string) => (part.text = value) }]
      : [],
  );
};

const toolCallSlots = (message: JsonRecord): TextSlot[] =>
  records(message.tool_calls).flatMap((toolCall) => {
    const fn = toolCall.function;
    if (!isRecord(fn) || typeof fn.arguments !== "string") return [];
    return jsonTextSlots(fn.arguments, (value) => (fn.arguments = value));
  });

export const openAIMessageSlots = (messages: JsonRecord[]): TextSlot[] =>
  messages.flatMap((message) => [...contentSlots(message), ...toolCallSlots(message)]);

/** An endpoint the wrapper does not redact was called on a wrapped client. */
export class PiiUncoveredEndpointError extends Error {
  readonly code = "pii_uncovered_endpoint";
  constructor(readonly endpoint: string) {
    super(
      `${endpoint} is not covered by PII redaction, so it was not sent. Use chat.completions.create or chat.completions.parse, or call it on the unwrapped client for input without personal data.`,
    );
  }
}

/** Client namespaces that are passed through: they send no conversation text. */
const ALLOWED_NAMESPACES = new Set(["models"]);

/**
 * A value read from the client that cannot send a request: a primitive (the API key, base URL,
 * timeout) or a plain options object. Resources, methods and class instances can send one.
 */
const isPlainData = (value: unknown): boolean => {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return true;
  if (typeof value === "function") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** A stand-in whose every call throws `PiiUncoveredEndpointError`. */
const refuse = (path: string): unknown =>
  new Proxy(
    function uncovered() {
      // Only a call target: the proxy traps every use.
    },
    {
      get: (_target, property) =>
        typeof property === "symbol" || property === "then"
          ? undefined
          : refuse(`${path}.${property}`),
      apply: () => {
        throw new PiiUncoveredEndpointError(path);
      },
      construct: () => {
        throw new PiiUncoveredEndpointError(path);
      },
    },
  );

/**
 * Proxies `target` so `own(property)` answers first, plain data passes through and anything
 * else that could send a request is refused under `path`.
 */
const guarded = <T extends object>(
  target: T,
  path: string,
  own: (property: string) => unknown,
): T =>
  new Proxy(target, {
    get: (inner, property, receiver) => {
      if (typeof property === "symbol") return Reflect.get(inner, property, receiver);
      const replaced = own(property);
      if (replaced !== undefined) return replaced;
      const value: unknown = Reflect.get(inner, property, receiver);
      return isPlainData(value) ? value : refuse(path ? `${path}.${property}` : property);
    },
  });

type Restore = { session: PiiSession; mappingId: string | undefined };

const restoreTextField = (holder: JsonRecord, key: string, { session, mappingId }: Restore) => {
  const raw = holder[key];
  if (typeof raw !== "string") return;
  const restored = session.restore(raw, { mappingId });
  holder[key] = restored;
  session.remember(restored, raw);
};

const restoreField = (holder: JsonRecord, key: string, { session, mappingId }: Restore) => {
  if (holder[key] != null) holder[key] = session.restore(holder[key], { mappingId });
};

const restoreMessage = (message: JsonRecord, context: Restore): void => {
  restoreTextField(message, "content", context);
  restoreField(message, "parsed", context);
  for (const toolCall of records(message.tool_calls)) {
    if (!isRecord(toolCall.function)) continue;
    restoreTextField(toolCall.function, "arguments", context);
    restoreField(toolCall.function, "parsed_arguments", context);
  }
};

const restoreDeltaContent = (
  delta: JsonRecord,
  finished: boolean,
  restorer: () => StreamRestorer,
) => {
  const hasContent = typeof delta.content === "string";
  if (!hasContent && !finished) return;
  let text = restorer().push(hasContent ? (delta.content as string) : "");
  if (finished) text += restorer().flush();
  if (hasContent || text) delta.content = text;
};

const restoreDeltaToolCalls = (
  delta: JsonRecord,
  argsFor: (toolIndex: number) => StreamRestorer,
) => {
  for (const toolCall of records(delta.tool_calls)) {
    const fn = toolCall.function;
    if (!isRecord(fn) || typeof fn.arguments !== "string") continue;
    fn.arguments = argsFor(typeof toolCall.index === "number" ? toolCall.index : 0).push(
      fn.arguments,
    );
  }
};

async function* restoreChunks(
  stream: AsyncIterable<unknown>,
  { session, mappingId }: Restore,
): AsyncGenerator<unknown> {
  const content = new StreamRestorers(() => session.streamRestorer({ json: false, mappingId }));
  const args = new StreamRestorers(() => session.streamRestorer({ json: true, mappingId }));
  for await (const chunk of stream) {
    for (const choice of records(isRecord(chunk) ? chunk.choices : undefined)) {
      if (!isRecord(choice.delta)) continue;
      const index = typeof choice.index === "number" ? choice.index : 0;
      restoreDeltaContent(choice.delta, choice.finish_reason != null, () =>
        content.for(`${index}`),
      );
      restoreDeltaToolCalls(choice.delta, (toolIndex) => args.for(`${index}:${toolIndex}`));
    }
    yield chunk;
  }
}

type StreamConstructor = new (
  iterator: () => AsyncIterator<unknown>,
  controller: AbortController,
  client?: unknown,
) => AsyncIterable<unknown>;

/**
 * The same kind of stream the SDK returned (`Stream`, with its `controller`, `tee()` and
 * `toReadableStream()`), reading restored chunks. Another async iterable becomes a generator.
 */
const restoreStream = (stream: JsonRecord, context: Restore): AsyncIterable<unknown> => {
  const source = stream as unknown as AsyncIterable<unknown>;
  if (typeof stream.constructor === "function" && stream.controller instanceof AbortController) {
    const StreamClass = stream.constructor as StreamConstructor;
    return new StreamClass(() => restoreChunks(source, context), stream.controller, stream._client);
  }
  return restoreChunks(source, context);
};

const restoreCompletion = (data: JsonRecord, context: Restore): JsonRecord => {
  for (const choice of records(data.choices)) {
    if (isRecord(choice.message)) restoreMessage(choice.message, context);
  }
  return data;
};

/** Restores each answer once: the SDK hands the same object to `then` and `withResponse`. */
const answerRestorer = (session: PiiSession) => {
  const restored = new WeakMap<object, unknown>();
  return (data: unknown, stream: boolean, mappingId: string | undefined): unknown => {
    if (!isRecord(data)) return data;
    if (!restored.has(data)) {
      const context = { session, mappingId };
      restored.set(data, stream ? restoreStream(data, context) : restoreCompletion(data, context));
    }
    return restored.get(data);
  };
};

interface ApiPromiseLike extends PromiseLike<unknown> {
  withResponse(): Promise<JsonRecord & { data: unknown }>;
  asResponse(): Promise<Response>;
}

/** `create` or `parse`: redacts the messages, then restores the answer and its helpers. */
const coveredMethod = (
  completions: JsonRecord,
  method: "create" | "parse",
  session: PiiSession,
) => {
  const restoreAnswer = answerRestorer(session);
  const send = completions[method] as (...args: unknown[]) => ApiPromiseLike;
  return (body: JsonRecord, requestOptions?: unknown) => {
    const sent = (async () => {
      const messages = structuredClone(records(body.messages));
      await session.redactSlots(openAIMessageSlots(messages));
      const mappingId = session.mappingId;
      // Kept inside an object so the SDK's APIPromise is not awaited here.
      const call = send.call(completions, { ...body, messages }, requestOptions);
      return { call, mappingId };
    })();
    const stream = method === "create" && Boolean(body.stream);
    const answer = sent.then(async ({ call, mappingId }) =>
      restoreAnswer(await call, stream, mappingId),
    );
    // A caller using only `withResponse()` handles its own rejection.
    answer.catch(() => undefined);
    return Object.assign(answer, {
      withResponse: () =>
        sent.then(async ({ call, mappingId }) => {
          const response = await call.withResponse();
          return { ...response, data: restoreAnswer(response.data, stream, mappingId) };
        }),
      asResponse: () => sent.then(({ call }) => call.asResponse()),
    });
  };
};

export interface PiiOpenAIOptions extends PiiSessionOptions {
  /** Share one session between clients, or keep it across requests. */
  session?: PiiSession;
}

/**
 * Wrap an `OpenAI` client so the model never sees PII. Use one wrapped client (or one `session`)
 * per conversation to keep the numbering stable; the session is on `client.piiSession`. `create`
 * and `parse` keep the SDK's `withResponse()`/`asResponse()`, and a stream keeps its helpers.
 */
export const wrapOpenAI = <T extends object>(
  client: T,
  options: PiiOpenAIOptions = {},
): T & { piiSession: PiiSession } => {
  const session = options.session ?? new PiiSession(options);
  const source = client as JsonRecord;
  const chat = source.chat as JsonRecord;
  const completions = chat.completions as JsonRecord;
  const methods: Record<string, unknown> = {
    create: coveredMethod(completions, "create", session),
    parse: coveredMethod(completions, "parse", session),
  };
  const wrappedCompletions = guarded(completions, "chat.completions", (p) => methods[p]);
  const wrappedChat = guarded(chat, "chat", (p) =>
    p === "completions" ? wrappedCompletions : undefined,
  );
  const withOptions = source.withOptions;
  const own: Record<string, () => unknown> = {
    chat: () => wrappedChat,
    piiSession: () => session,
    withOptions: () =>
      typeof withOptions === "function"
        ? (...args: unknown[]) => wrapOpenAI(withOptions.apply(source, args) as object, { session })
        : undefined,
  };
  return guarded(source, "", (property) => {
    if (own[property]) return own[property]();
    return ALLOWED_NAMESPACES.has(property) ? source[property] : undefined;
  }) as T & { piiSession: PiiSession };
};
