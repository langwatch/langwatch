import type { SimulationMessage } from "@langwatch/scenario-contract";
import { type DisplayPart, flattenMessages } from "@langwatch/trace-contract/conversation";
import { useMemo } from "react";

import { ConversationThread } from "../../../behavior/lent-trace.tsx";
import { useSequentialAudioPlayback } from "../../../behavior/use-sequential-audio-playback.ts";
import type { StreamingMessage } from "../../../behavior/use-simulation-streaming-state.ts";
import type { NextSpeaker } from "../../elements/next-speaker.ts";
import { ChangeList } from "../../elements/run-hook-bands.tsx";
import { TypingBubble } from "../../elements/typing-bubble.tsx";
import { MediaPart } from "../media-part.tsx";
import { RunTurnSeparator } from "./run-turn-separator.tsx";

export interface ScenarioMessageRendererProps {
  messages: SimulationMessage[];
  streamingMessages?: StreamingMessage[];
  variant: "grid" | "drawer";
  /** Project that owns the stored objects in this message thread. */
  projectId: string;
  /** Whose message the run is waiting for, drawn as dots under the thread. */
  typingRole?: NextSpeaker;
  /** A voice run the reader placed themselves, so their turns read as "You". */
  isHumanCaller?: boolean;
  /** What the call block reported on each turn, numbered from one; shown under its label. */
  changesOfTurn?: (turnNumber: number) => readonly string[];
}

/**
 * A scenario run's transcript. Flattening and rendering live in the shared
 * conversation renderer; this component's job is swapped roles (`user` is
 * the simulated user, `assistant` the agent) plus media and turn separators.
 */
export function ScenarioMessageRenderer({
  messages,
  streamingMessages,
  variant,
  projectId,
  typingRole,
  isHumanCaller = false,
  changesOfTurn,
}: ScenarioMessageRendererProps) {
  const parts = useMemo(
    () => flattenMessages(overlayPreviews(messages, streamingMessages ?? [])),
    [messages, streamingMessages],
  );

  const audioPlaybackFor = useConversationAudio(parts);

  return (
    <>
      <ConversationThread
        parts={parts}
        variant={variant === "grid" ? "compact" : "regular"}
        roleMode={isHumanCaller ? "scenario-human-caller" : "scenario"}
        projectId={projectId}
        audioPlaybackFor={audioPlaybackFor}
        renderMediaPart={({ part, projectId: owner, audioPlayback }) => (
          <MediaPart part={part} projectId={owner} audioPlayback={audioPlayback} />
        )}
        renderTurnSeparator={({ index, traceId }) => {
          const changes = changesOfTurn?.(index) ?? [];
          return (
            <>
              {traceId ? <RunTurnSeparator index={index} traceId={traceId} /> : null}
              {changes.length > 0 && <ChangeList changes={changes} testId="turn-changes" />}
            </>
          );
        }}
      />
      {typingRole ? (
        <TypingBubble role={typingRole} size={variant === "grid" ? "compact" : "regular"} />
      ) : null}
    </>
  );
}

/**
 * A preview stays until the stored row matches it, so a live preview takes its
 * stored row's place; previews with no stored row yet trail the thread. A
 * completed preview with no text (a tool-only reply) leaves its row as stored.
 */
function overlayPreviews(
  messages: SimulationMessage[],
  streamingMessages: StreamingMessage[],
): { messages: SimulationMessage[]; streaming: StreamingMessage[] } {
  const previews = new Map(
    streamingMessages
      .filter((preview) => preview.status === "streaming" || preview.content)
      .map((preview) => [preview.messageId, preview]),
  );
  const storedIds = new Set(messages.map((message) => message.id));

  const overlaid = messages.map((message) => {
    const preview = message.id ? previews.get(message.id) : void 0;
    if (!preview) return message;
    return { id: preview.messageId, role: preview.role, content: preview.content || "…" };
  });

  return {
    messages: overlaid,
    streaming: streamingMessages.filter((preview) => !storedIds.has(preview.messageId)),
  };
}

/**
 * Sequential audio playback for a thread's parts: one clip finishing starts
 * the next. Ordered ids are filtered to audio so a sibling video can't
 * offset "next"; the accessor answers `undefined` for any non-audio part.
 */
function useConversationAudio(parts: DisplayPart[]) {
  const orderedIds = useMemo(() => parts.filter(isAudioPart).map((part) => part.id), [parts]);

  const { getAudioProps } = useSequentialAudioPlayback({ orderedIds });

  return (part: DisplayPart) => (isAudioPart(part) ? getAudioProps(part.id) : undefined);
}

function isAudioPart(part: DisplayPart): part is Extract<DisplayPart, { kind: "media" }> {
  return part.kind === "media" && part.part.type === "audio";
}
