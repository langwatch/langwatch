import { Text, VStack } from "@langwatch/design-system/primitives";
import type { ScenarioCallChanges, SimulationMessage } from "@langwatch/scenario-contract";
import { type DisplayPart, flattenMessages } from "@langwatch/trace-contract/conversation";
import { useMemo } from "react";

import { ConversationThread } from "../../../behavior/lent-trace.tsx";
import { useSequentialAudioPlayback } from "../../../behavior/use-sequential-audio-playback.ts";
import type { StreamingMessage } from "../../../behavior/use-simulation-streaming-state.ts";
import { placeCallChanges } from "../../../model/run-hooks.ts";
import type { NextSpeaker } from "../../elements/next-speaker.ts";
import { ChangeList } from "../../elements/run-hook-bands.tsx";
import { BandLabel } from "../../elements/run-hook-state.tsx";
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
  /** What the call block reported it changed on each turn, shown under that turn's reply. */
  callChanges?: readonly ScenarioCallChanges[];
  /** The run dropped the later turns' changes as over the cap. */
  callsTooLarge?: boolean;
  /** A red team run, whose replies cannot be matched to its calls. */
  turnsRollBack?: boolean;
}

/**
 * A scenario run's transcript, drawn by the shared conversation renderer. This adds swapped roles
 * (`user` is the simulated user, `assistant` the agent), media, turn separators and what each
 * turn's call block changed (ADR-237).
 */
export function ScenarioMessageRenderer({
  messages,
  streamingMessages,
  variant,
  projectId,
  typingRole,
  isHumanCaller = false,
  callChanges = [],
  callsTooLarge = false,
  turnsRollBack = false,
}: ScenarioMessageRendererProps) {
  const { thread, parts } = useMemo(() => {
    const overlaid = overlayPreviews(messages, streamingMessages ?? []);
    return { thread: overlaid.messages, parts: flattenMessages(overlaid) };
  }, [messages, streamingMessages]);

  const audioPlaybackFor = useConversationAudio(parts);
  // The messages the thread draws, so each call's anchor is a part the thread holds.
  const placed = placeCallChanges({
    messages: thread,
    calls: callChanges.filter((call) => call.changes.length > 0),
    turnsRollBack,
  });
  const droppedTurns = callChanges.filter((call) => call.changesTooLarge === true);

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
        renderTurnSeparator={({ index, traceId }) =>
          traceId ? <RunTurnSeparator index={index} traceId={traceId} /> : null
        }
        renderPartActions={(part) => {
          const changes = placed.underPart.get(part.id);
          return changes ? <ChangeList changes={changes} testId="turn-changes" /> : null;
        }}
      />
      {placed.unplaced.map((call) => (
        <VStack key={call.turn} align="stretch" gap={0} data-testid="turn-changes-unplaced">
          <BandLabel>Changed on turn {call.turn + 1}</BandLabel>
          <ChangeList changes={call.changes} testId="turn-changes" />
        </VStack>
      ))}
      {droppedTurns.map((call) => (
        <Text key={call.turn} fontSize="xs" color="fg.muted" data-testid="turn-changes-dropped">
          Turn {call.turn + 1}'s changes were over a limit, so the run keeps no copy of them.
        </Text>
      ))}
      {callsTooLarge && (
        <Text fontSize="xs" color="fg.muted" data-testid="turn-changes-too-large">
          Later turns' changes were over 64 KiB in all, so the run keeps no copy of them.
        </Text>
      )}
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
