import type { StreamRestorer } from "./restore";
/**
 * Redact-and-restore around an OpenAI client's chat completions. Outgoing
 * messages are redacted, so the model only sees placeholders. In the answer,
 * tool call arguments and content are restored, so the app's tools run with
 * real values. Tool results sent back on the next turn are redacted again
 * with the same numbering, since the session carries the mapping.
 */
import { PiiSession, type PiiSessionOptions, type TextSlot } from "./session";

type AnyRecord = Record<string, any>;

export const openAIMessageSlots = (messages: AnyRecord[]): TextSlot[] => {
  const slots: TextSlot[] = [];
  for (const message of messages) {
    if (typeof message.content === "string" && message.content) {
      slots.push({ text: message.content, set: (value) => (message.content = value) });
    } else if (Array.isArray(message.content)) {
      for (const part of message.content as AnyRecord[]) {
        if (part?.type === "text" && typeof part.text === "string" && part.text) {
          slots.push({ text: part.text, set: (value) => (part.text = value) });
        }
      }
    }
    for (const toolCall of (message.tool_calls ?? []) as AnyRecord[]) {
      const fn = toolCall?.function as AnyRecord | undefined;
      if (fn && typeof fn.arguments === "string") {
        slots.push({ text: fn.arguments, set: (value) => (fn.arguments = value) });
      }
    }
  }
  return slots;
};

const restoreCompletion = (
  completion: AnyRecord,
  session: PiiSession,
  mappingId: string | undefined,
): void => {
  for (const choice of (completion?.choices ?? []) as AnyRecord[]) {
    const message = choice.message as AnyRecord | undefined;
    if (!message) continue;
    if (typeof message.content === "string") {
      const raw = message.content;
      message.content = session.restore(raw, { mappingId });
      session.remember(message.content, raw);
    }
    for (const toolCall of (message.tool_calls ?? []) as AnyRecord[]) {
      if (typeof toolCall.function?.arguments === "string") {
        const raw = toolCall.function.arguments as string;
        toolCall.function.arguments = session.restore(raw, { mappingId });
        session.remember(toolCall.function.arguments, raw);
      }
    }
  }
};

async function* restoreStream(
  stream: AsyncIterable<AnyRecord>,
  session: PiiSession,
  mappingId: string | undefined,
): AsyncGenerator<AnyRecord> {
  const content = new Map<number, StreamRestorer>();
  const args = new Map<string, StreamRestorer>();
  const restorerFor = <K>(store: Map<K, StreamRestorer>, key: K, json: boolean) => {
    let restorer = store.get(key);
    if (!restorer) {
      restorer = session.streamRestorer({ json, mappingId });
      store.set(key, restorer);
    }
    return restorer;
  };

  for await (const chunk of stream) {
    for (const choice of (chunk?.choices ?? []) as AnyRecord[]) {
      const index = (choice.index as number | undefined) ?? 0;
      const delta = choice.delta as AnyRecord | undefined;
      if (!delta) continue;
      const finished = choice.finish_reason != null;
      if (typeof delta.content === "string" || finished) {
        const restorer = restorerFor(content, index, false);
        let text = restorer.push(typeof delta.content === "string" ? delta.content : "");
        if (finished) text += restorer.flush();
        if (typeof delta.content === "string" || text) delta.content = text;
      }
      for (const toolCall of (delta.tool_calls ?? []) as AnyRecord[]) {
        if (typeof toolCall.function?.arguments === "string") {
          const key = `${index}:${(toolCall.index as number | undefined) ?? 0}`;
          toolCall.function.arguments = restorerFor(args, key, true).push(
            toolCall.function.arguments,
          );
        }
      }
    }
    yield chunk;
  }
}

export interface PiiOpenAIOptions extends PiiSessionOptions {
  /** Share one session between clients, or keep it across requests. */
  session?: PiiSession;
}

/**
 * Wrap an `OpenAI` client so the model never sees PII. Use one wrapped
 * client (or one `session`) per conversation to keep the numbering stable.
 * The session is on `client.piiSession`.
 */
export const wrapOpenAI = <T extends object>(
  client: T,
  options: PiiOpenAIOptions = {},
): T & { piiSession: PiiSession } => {
  const session = options.session ?? new PiiSession(options);
  const source = client as AnyRecord;
  const completions = source.chat.completions as AnyRecord;

  const create = async (body: AnyRecord, requestOptions?: unknown) => {
    const messages = structuredClone(body.messages ?? []) as AnyRecord[];
    await session.redactSlots(openAIMessageSlots(messages));
    const mappingId = session.mappingId;
    const response = await completions.create.call(
      completions,
      { ...body, messages },
      requestOptions,
    );
    if (body.stream) {
      return restoreStream(response as AsyncIterable<AnyRecord>, session, mappingId);
    }
    restoreCompletion(response as AnyRecord, session, mappingId);
    return response;
  };

  const wrappedCompletions = new Proxy(completions, {
    get: (target, property, receiver) =>
      property === "create" ? create : Reflect.get(target, property, receiver),
  });
  const wrappedChat = new Proxy(source.chat as AnyRecord, {
    get: (target, property, receiver) =>
      property === "completions" ? wrappedCompletions : Reflect.get(target, property, receiver),
  });
  return new Proxy(source, {
    get: (target, property, receiver) => {
      if (property === "chat") return wrappedChat;
      if (property === "piiSession") return session;
      return Reflect.get(target, property, receiver);
    },
  }) as T & { piiSession: PiiSession };
};
