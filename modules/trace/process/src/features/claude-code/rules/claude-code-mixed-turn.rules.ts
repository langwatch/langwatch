import type { ChatMessage, LegacySpanInputOutput } from "@langwatch/trace-contract";

/** A turn mixing tool results with other text: as one message, and by who wrote each part. */
interface MixedTurn {
  whole: ChatMessage;
  parts: ChatMessage[];
}

/**
 * The mixed turns of joined inputs, by the `tool` message standing in for each: no answer can
 * carry one, no sender can set one. Messages must not be copied before {@link openMixedTurns}: a
 * copy has no entry, so a viewer without tool calls reads it hidden whole, as any tool message.
 */
const mixedTurns = new WeakMap<ChatMessage, MixedTurn>();

/** The message standing in for a mixed turn until {@link openMixedTurns} knows the viewer. */
export function holdMixedTurn(turn: MixedTurn): ChatMessage {
  const standIn: ChatMessage = { ...turn.whole, role: "tool" };
  mixedTurns.set(standIn, turn);

  return standIn;
}

/** A message as it was sent: a stand-in reads as its turn's one message, under its own role. */
export function readSentMessage(message: ChatMessage): ChatMessage {
  return mixedTurns.get(message)?.whole ?? message;
}

/**
 * A message with what it was sent as replaced. A mixed turn keeps its parts, so a viewer without
 * tool calls never reads the replacement, which can tell the length of the results it hides.
 */
export function replaceSentMessage({
  message,
  sent,
}: {
  message: ChatMessage;
  sent: ChatMessage;
}): ChatMessage {
  const turn = mixedTurns.get(message);

  return turn ? holdMixedTurn({ ...turn, whole: sent }) : sent;
}

/**
 * A span's input or output with each mixed turn put back: as the one message it was sent as for a
 * viewer who may see tool calls, else in parts, so the results can be hidden and the rest read.
 */
export function openMixedTurns({
  io,
  showsToolCalls,
}: {
  io: LegacySpanInputOutput;
  showsToolCalls: boolean;
}): LegacySpanInputOutput {
  if (io.type !== "chat_messages" || !Array.isArray(io.value)) return io;
  const value = io.value.flatMap((message) => {
    const turn = mixedTurns.get(message);
    if (!turn) return [message];

    return showsToolCalls ? [turn.whole] : turn.parts;
  });

  return { ...io, value };
}
