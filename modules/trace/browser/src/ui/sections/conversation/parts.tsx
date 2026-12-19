import { useProxiedImageUrl } from "@langwatch/design-system/external-image";
import { Box, Image, Text, VStack } from "@langwatch/design-system/primitives";
import { getDisplayRoleVisuals } from "@langwatch/design-system/role-visuals";
import { parseStoredObjectFileReference } from "@langwatch/stored-object-contract";
import type {
  ConversationAudioPlayback,
  RenderConversationMediaPart,
} from "@langwatch/trace-client";
import type { ConversationRoleMode, DisplayPart } from "@langwatch/trace-contract/conversation";
import type { ReactNode } from "react";

import { useStoredObjectUrl } from "../../../behavior/stored-object/use-stored-object-url.ts";
import { Bubble } from "../explorer/trace-table/registry/addons/conversation/bubble.tsx";
import { RenderInputOutput } from "../traces/render-input-output.tsx";
import { ToolPairCard } from "../transcript/tool-blocks.tsx";
import { ErrorMessage } from "./error-message.tsx";
import { findStructuredOutput } from "./structured-output.ts";

/**
 * One component per part kind, so the thread's job is choosing between them
 * rather than holding every layout decision in one switch.
 */

// Align to display role (not wire role) to match Bubble's behavior and
// handle scenario role swapping.
function alignForRole({
  role,
  roleMode = "chat",
}: {
  role?: string;
  roleMode?: ConversationRoleMode;
}): "flex-start" | "flex-end" {
  const { displayRole } = getDisplayRoleVisuals(role === "assistant" ? "assistant" : "user", {
    isScenario: roleMode !== "chat",
    isHumanCaller: roleMode === "scenario-human-caller",
  });
  return displayRole === "user" ? "flex-start" : "flex-end";
}

const textAlignForRole = ({
  role,
  roleMode = "chat",
}: {
  role?: string;
  roleMode?: ConversationRoleMode;
}): "left" | "right" => (alignForRole({ role, roleMode }) === "flex-start" ? "left" : "right");

export function TextPart({
  part,
  compact,
  roleMode,
  labels,
  shouldRenderStructuredOutput,
  actions,
}: {
  part: Extract<DisplayPart, { kind: "text" }>;
  compact: boolean;
  roleMode: ConversationRoleMode;
  labels?: { user?: string; assistant?: string };
  shouldRenderStructuredOutput: boolean;
  actions?: ReactNode;
}) {
  const structured =
    shouldRenderStructuredOutput && part.role === "assistant"
      ? findStructuredOutput(part.content)
      : undefined;

  const align = alignForRole({ role: part.role, roleMode });

  if (structured) {
    return (
      <VStack align={align} width="100%" gap={1}>
        <Box
          as="pre"
          borderRadius="6px"
          padding={4}
          borderWidth="1px"
          borderColor="border.emphasized"
          width="full"
          whiteSpace="pre-wrap"
        >
          <RenderInputOutput value={structured} showTools />
        </Box>
        {actions && (
          <PartActionsRow align={align} compact={compact}>
            {actions}
          </PartActionsRow>
        )}
      </VStack>
    );
  }

  const sourceRole = part.role === "assistant" ? "assistant" : "user";
  const visuals = getDisplayRoleVisuals(sourceRole, {
    isScenario: roleMode !== "chat",
    isHumanCaller: roleMode === "scenario-human-caller",
  });
  const RoleIcon = visuals.Icon;
  // Keyed by the role the message was sent with rather than the side it is
  // drawn on, so a caller names the speakers it knows about without having to
  // know which edge of the thread `roleMode` will put them against.
  const label = labels?.[sourceRole] ?? visuals.bubbleLabel;

  return (
    <VStack align={align} data-align={align} gap={0} width="100%" className="group" as="fieldset">
      <Bubble
        side={visuals.displayRole === "user" ? "left" : "right"}
        tone={visuals.displayRole}
        label={label}
        icon={<RoleIcon />}
        text={part.content}
        reasoning={part.reasoning}
        size={compact ? "compact" : "regular"}
        maxChars={compact ? 320 : 800}
      />
      {actions && (
        <PartActionsRow align={align} compact={compact}>
          {actions}
        </PartActionsRow>
      )}
    </VStack>
  );
}

const AVATAR_COLUMN = { regular: "34px", compact: "30px" } as const;

function PartActionsRow({
  align,
  compact = false,
  children,
}: {
  align: "flex-start" | "flex-end";
  compact?: boolean;
  children: ReactNode;
}) {
  const inset = AVATAR_COLUMN[compact ? "compact" : "regular"];
  return (
    <Box
      paddingTop={1}
      paddingStart={align === "flex-start" ? inset : 0}
      paddingEnd={align === "flex-end" ? inset : 0}
    >
      {children}
    </Box>
  );
}

export function ImagePart({
  part,
  roleMode = "chat",
}: {
  part: Extract<DisplayPart, { kind: "image" }>;
  roleMode?: ConversationRoleMode;
}) {
  const align = alignForRole({ role: part.role, roleMode });
  const resolved = useStoredObjectUrl({ reference: part.src });
  // An outside picture loads through the image proxy, or a share page's signed address.
  const proxy = useProxiedImageUrl();
  const isStored = parseStoredObjectFileReference(part.src) !== undefined;
  return (
    <VStack align={align} data-align={align}>
      {resolved.status === "failed" && (
        <Text fontSize="xs" color="fg.muted">
          Image unavailable
        </Text>
      )}
      {/* Chakra's Image emits a bare <img>, and one with no alt is announced
          as its URL. The conversation does not carry a caption for these, so
          the role it arrived under is the most a screen reader can be told. */}
      {resolved.status === "ready" && (
        <Image
          src={isStored ? resolved.url : proxy(resolved.url)}
          alt={part.role ? `Image from ${part.role}` : "Image in conversation"}
          maxH="200px"
          borderRadius="md"
        />
      )}
    </VStack>
  );
}

/**
 * One media part, drawn by the host. The player itself is a render port,
 * not an import: the component that probes a stored object and
 * coordinates playback belongs to the owning surface, unreachable here.
 */
export type { RenderConversationMediaPart as RenderMediaPart } from "@langwatch/trace-client";

export function MediaRow({
  part,
  projectId,
  audioPlayback,
  roleMode = "chat",
  renderMediaPart,
}: {
  part: Extract<DisplayPart, { kind: "media" }>;
  projectId: string;
  audioPlayback?: ConversationAudioPlayback;
  roleMode?: ConversationRoleMode;
  renderMediaPart: RenderConversationMediaPart;
}) {
  const align = alignForRole({ role: part.role, roleMode });
  // Players stretch to the container; attachment chips hug the side the message
  // came from, the way a bubble would. Mirrored into `data-media-align` because
  // jsdom cannot read compiled flex styles.
  const innerAlign = part.part.type === "binary" ? align : ("stretch" as const);

  return (
    <VStack align={align} data-align={align} width="100%">
      <VStack
        align={innerAlign}
        data-media-align={innerAlign}
        gap={1}
        width={{ base: "100%", md: "min(420px, 95%)" }}
      >
        {renderMediaPart({ part: part.part, projectId, audioPlayback })}
        {part.transcript && (
          <Text
            fontSize="xs"
            color="fg.muted"
            fontStyle="italic"
            paddingX={2}
            textAlign={textAlignForRole({ role: part.role, roleMode })}
          >
            {part.transcript}
          </Text>
        )}
      </VStack>
    </VStack>
  );
}

export function ToolPart({
  part,
  compact,
}: {
  part: Extract<DisplayPart, { kind: "tool" }>;
  compact: boolean;
}) {
  return (
    <Box width="full" maxW={compact ? "100%" : "85%"}>
      <ToolPairCard
        name={part.name}
        input={part.arguments}
        id={part.toolCallId}
        result={part.result ?? null}
      />
    </Box>
  );
}

export function ErrorPart({ part }: { part: Extract<DisplayPart, { kind: "error" }> }) {
  return (
    <Box width="100%">
      <ErrorMessage error={part.error} />
    </Box>
  );
}
