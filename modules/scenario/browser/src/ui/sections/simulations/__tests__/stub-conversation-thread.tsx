/**
 * A synchronous stand-in for the thread trace lends: turns from the trace kit,
 * and this module's own media, audio playback, part actions and turn separators drawn as
 * handed in. How trace draws each part is covered by trace's own suite.
 */
import type { ConversationThreadProps } from "@langwatch/trace-client";
import { type DisplayPart, groupIntoTurns } from "@langwatch/trace-contract/conversation";

export function StubConversationThread({
  parts,
  variant,
  projectId,
  live = false,
  renderMediaPart,
  renderTurnSeparator,
  renderPartActions,
  audioPlaybackFor,
}: ConversationThreadProps) {
  const drawPart = (part: DisplayPart) => {
    if (part.kind === "media") {
      return (
        <div key={part.id}>
          {renderMediaPart({ part: part.part, projectId, audioPlayback: audioPlaybackFor?.(part) })}
          {part.transcript && <em>{part.transcript}</em>}
        </div>
      );
    }
    if (part.kind === "text") {
      return (
        <div key={part.id}>
          <p>{part.content}</p>
          {renderPartActions?.(part)}
        </div>
      );
    }
    return <div key={part.id} data-part-kind={part.kind} />;
  };

  if (variant === "compact") return <>{parts.map(drawPart)}</>;
  return (
    <>
      {groupIntoTurns(parts, { live }).map((turn) => (
        <div key={turn.key}>
          {turn.turnNumber != null &&
            renderTurnSeparator?.({ index: turn.turnNumber, traceId: turn.traceId, live })}
          {turn.parts.map(drawPart)}
        </div>
      ))}
    </>
  );
}
