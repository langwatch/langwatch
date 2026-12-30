import { chakra, Flex, HStack, Icon, Text, VStack } from "@langwatch/design-system/primitives";
import {
  collectMediaParts,
  type MediaPartData,
  type TraceMediaRef,
} from "@langwatch/trace-contract";
import { ArrowDown, ArrowUp, AudioLines, Bot, Film, Paperclip, User, Wrench } from "lucide-react";
import type React from "react";
import { Fragment, memo, type ReactNode, useLayoutEffect, useMemo, useRef } from "react";

import { formatPreview } from "../../../../behavior/preview-formatter.ts";
import { useStoredObjectUrl } from "../../../../behavior/stored-object/use-stored-object-url.ts";
import {
  type Density,
  useDensityStore,
} from "../../../../features/explorer/behavior/density.store.ts";
import { tryParseChat } from "../../../../model/explorer/trace-table/chat-content.ts";
import { useDensityTokens } from "../hooks/use-density-tokens.ts";

const COMFORTABLE_LABEL_WIDTH = "68px";

interface IOPreviewProps {
  input: string | null;
  output: string | null;
  /**
   * Media refs from the trace summary (fold-derived). When present they are the source
   * of truth for the row's thumbnail/indicators — the summary's input/output are
   * flattened text with no parts left to parse.
   */
  inputMediaRefs?: TraceMediaRef[];
  outputMediaRefs?: TraceMediaRef[];
  /**
   * Render a muted "— no input/output recorded" row for a null side when the other side
   * has content. Off by default so non-list consumers (ConversationCell) keep their
   * current shape.
   */
  showMissingPlaceholders?: boolean;
  inputRedacted?: boolean | null;
  outputRedacted?: boolean | null;
  /** Fixes the density for a list outside the trace table; absent, the reader's own choice. */
  density?: Density;
}

// memo: the addon cell re-renders with identical props whenever the table
// re-renders (density is read via the store INSIDE, so density flips still
// propagate); the preview parse work is additionally cached per row below.
export const IOPreview = memo(function IOPreview({
  input,
  output,
  inputMediaRefs,
  outputMediaRefs,
  showMissingPlaceholders = false,
  inputRedacted,
  outputRedacted,
  density: fixedDensity,
}: IOPreviewProps) {
  const chosenDensity = useDensityStore((s) => s.density);
  const density = fixedDensity ?? chosenDensity;
  const placeholders = missingPlaceholderSides({
    input,
    output,
    showMissingPlaceholders,
    inputRedacted,
    outputRedacted,
  });
  if (density === "comfortable") {
    return (
      <ComfortableIOPreview
        input={input}
        output={output}
        inputMediaRefs={inputMediaRefs}
        outputMediaRefs={outputMediaRefs}
        placeholders={placeholders}
      />
    );
  }
  return (
    <CompactIOPreview
      input={input}
      output={output}
      inputMediaRefs={inputMediaRefs}
      outputMediaRefs={outputMediaRefs}
      placeholders={placeholders}
    />
  );
});

interface MissingPlaceholderSides {
  input: boolean;
  output: boolean;
}

/**
 * Which sides get a "— no X recorded" placeholder: only a null side opposite a recorded
 * one, never a redacted side (RedactedField semantics belong to the drawer; here
 * silence is the only honest treatment for hidden content).
 */
function missingPlaceholderSides({
  input,
  output,
  showMissingPlaceholders,
  inputRedacted,
  outputRedacted,
}: {
  input: string | null;
  output: string | null;
  showMissingPlaceholders: boolean;
  inputRedacted?: boolean | null;
  outputRedacted?: boolean | null;
}): MissingPlaceholderSides {
  if (!showMissingPlaceholders) return { input: false, output: false };
  return {
    input: input === null && output !== null && inputRedacted !== true,
    output: output === null && input !== null && outputRedacted !== true,
  };
}

/**
 * Build the row data once per cell.
 */
const BreakMarker = () => (
  <chakra.span
    data-newline-marker=""
    aria-hidden="true"
    userSelect="none"
    display="inline-block"
    width="0"
    overflow="visible"
    whiteSpace="nowrap"
    verticalAlign="baseline"
    color="fg.subtle"
    css={{ "&::after": { content: '"↵"', marginInlineStart: "0.45em" } }}
  />
);

const CLAMP_LINES = 2;

/**
 * CSS rule that blanks a `BreakMarker` glyph once it's been tagged
 * `data-newline-marker-hidden` by `useBreakMarkerClampGuard`.
 */
const HIDE_TRUNCATED_MARKER = {
  "& [data-newline-marker][data-newline-marker-hidden]::after": {
    content: '""',
  },
} as const;

/**
 * A `BreakMarker` only collides with the line clamp's `…` ellipsis when the cell
 * overflows AND the marker sits on the last visible (clamped) line — that's the single
 * line the clamp paints the ellipsis on.
 */
export function shouldHideBreakMarker({
  truncated,
  markerTop,
  clampHeight,
}: {
  truncated: boolean;
  markerTop: number;
  clampHeight: number;
}): boolean {
  if (!truncated) return false;
  const lastVisibleLineTop = (clampHeight * (CLAMP_LINES - 1)) / CLAMP_LINES;
  return markerTop >= lastVisibleLineTop - 1;
}

/**
 * Tags the break markers that would overlap the clamp's `…` with
 * `data-newline-marker-hidden` (see `shouldHideBreakMarker`). Re-evaluates on resize so
 * it tracks column-width changes, not just the first paint.
 */
function useBreakMarkerClampGuard(text: string) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const truncated = el.scrollHeight > el.clientHeight + 1;
      const clampHeight = el.clientHeight;
      el.querySelectorAll<HTMLElement>("[data-newline-marker]").forEach((m) => {
        m.toggleAttribute(
          "data-newline-marker-hidden",
          shouldHideBreakMarker({
            truncated,
            markerTop: m.offsetTop,
            clampHeight,
          }),
        );
      });
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return ref;
}

/**
 * Line-clamped preview text that renders hard breaks as non-selectable `↵` markers and
 * suppresses only the marker on the truncated line (see `useBreakMarkerClampGuard`).
 */
const ClampedPreviewText: React.FC<{ text: string } & React.ComponentProps<typeof Text>> = ({
  text,
  css,
  ...rest
}) => {
  const ref = useBreakMarkerClampGuard(text);
  return (
    <Text
      ref={ref}
      position="relative"
      whiteSpace="pre-line"
      lineClamp={CLAMP_LINES}
      width="full"
      minWidth={0}
      css={{ ...HIDE_TRUNCATED_MARKER, ...(css as object) }}
      {...rest}
    >
      {renderWithBreakMarkers(text)}
    </Text>
  );
};

/**
 * Render preview text with a hard break shown as a trailing `BreakMarker` on each
 * broken line, followed by a real `\n` (the parent `Text` uses `whiteSpace="pre-line"`,
 * so the `\n` produces the actual visual wrap).
 */
function renderWithBreakMarkers(text: string): ReactNode {
  // Strip trailing whitespace so we never end on a break, normalize CRLF/CR so
  // a stray `\r` can't cling to a line, then collapse runs of blank lines to a
  // single break. A compact two-line preview shows content, not blank gaps,
  // and its text is already a processed preview (markdown-unwrapped and
  // truncated), not the verbatim source — so blank-line fidelity isn't a goal.
  const normalized = text.replace(/\s+$/u, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split(/\n+/);
  if (lines.length <= 1) return normalized;
  return lines.map((line, i) => (
    <Fragment key={i}>
      {line}
      {i < lines.length - 1 && (
        <>
          <BreakMarker />
          {"\n"}
        </>
      )}
    </Fragment>
  ));
}

/**
 * Compact media summary for a preview row: the first image becomes a small thumbnail
 * below the preview text (same text-then-media order as the drawer), everything else
 * collapses into per-kind indicator icons inline before the text.
 */
interface RowMedia {
  imageSrc: string | null;
  hasAudio: boolean;
  hasVideo: boolean;
  hasAttachment: boolean;
}

const NO_ROW_MEDIA: RowMedia = {
  imageSrc: null,
  hasAudio: false,
  hasVideo: false,
  hasAttachment: false,
};

function mediaSrc(media: Extract<MediaPartData, { source: unknown }>): string {
  return media.source.type === "url"
    ? media.source.value
    : `data:${media.source.mimeType};base64,${media.source.value}`;
}

/** Summary-provided refs → the row media summary (preferred source). */
function rowMediaFromRefs(refs: TraceMediaRef[] | undefined): RowMedia | null {
  if (!refs || refs.length === 0) return null;
  const summary: RowMedia = { ...NO_ROW_MEDIA };
  for (const ref of refs) {
    if (ref.kind === "image") summary.imageSrc ??= ref.url;
    else if (ref.kind === "audio") summary.hasAudio = true;
    else if (ref.kind === "video") summary.hasVideo = true;
    else summary.hasAttachment = true;
  }
  return summary;
}

function collectRowMedia(raw: string | null): RowMedia {
  if (raw === null) return NO_ROW_MEDIA;
  const parts = collectMediaParts(raw);
  if (parts.length === 0) return NO_ROW_MEDIA;
  const summary: RowMedia = { ...NO_ROW_MEDIA };
  for (const part of parts) addMediaPart(summary, part);
  return summary;
}

/** Folds one parsed media part into the row's media summary. */
function addMediaPart(summary: RowMedia, part: MediaPartData): void {
  if (part.type === "image") {
    summary.imageSrc ??= mediaSrc(part);
    return;
  }
  if (part.type === "audio") {
    summary.hasAudio = true;
    return;
  }
  if (part.type !== "binary") {
    summary.hasVideo = true;
    return;
  }
  const mime = part.mimeType.toLowerCase();
  if (mime.startsWith("audio/")) summary.hasAudio = true;
  else if (mime.startsWith("video/")) summary.hasVideo = true;
  else if (mime.startsWith("image/")) {
    summary.imageSrc ??=
      part.url ?? (part.data ? `data:${part.mimeType};base64,${part.data}` : null);
  } else summary.hasAttachment = true;
}

/**
 * Per-kind indicator icons rendered inline at the start of a preview row.
 * Renders nothing when the row has no audio/video/attachment media (the
 * image thumbnail is rendered separately, below the text).
 */
const RowMediaIndicators: React.FC<{ media: RowMedia }> = ({ media }) => {
  if (!media.hasAudio && !media.hasVideo && !media.hasAttachment) {
    return null;
  }
  return (
    <Flex align="center" gap={1} flexShrink={0}>
      {media.hasAudio && (
        <Icon boxSize="12px" color="fg.muted" data-testid="io-preview-audio">
          <AudioLines />
        </Icon>
      )}
      {media.hasVideo && (
        <Icon boxSize="12px" color="fg.muted" data-testid="io-preview-video">
          <Film />
        </Icon>
      )}
      {media.hasAttachment && (
        <Icon boxSize="12px" color="fg.muted" data-testid="io-preview-attachment">
          <Paperclip />
        </Icon>
      )}
    </Flex>
  );
};

/**
 * The row's image, rendered on its own line below the preview text — the
 * same text-then-media order the drawer uses. Height-capped with natural
 * aspect ratio; a width cap crops runaway panoramas.
 */
const RowThumbnail: React.FC<{ src: string; height: string }> = ({ src, height }) => {
  const resolved = useStoredObjectUrl({ reference: src });
  if (resolved.status !== "ready") return null;
  return (
    <img
      data-testid="io-preview-thumbnail"
      src={resolved.url}
      alt=""
      loading="lazy"
      style={{
        height,
        width: "auto",
        maxWidth: "160px",
        objectFit: "cover",
        borderRadius: "4px",
        display: "block",
      }}
    />
  );
};

function buildRow(
  raw: string | null,
  refs?: TraceMediaRef[],
): {
  text: string;
  isChat: boolean;
  isTool: boolean;
  media: RowMedia;
} {
  if (raw === null && (!refs || refs.length === 0))
    return { text: "", isChat: false, isTool: false, media: NO_ROW_MEDIA };
  const parsed = raw === null ? null : tryParseChat(raw);
  // Keep newlines as real `\n` — the row text renders them with
  // `whiteSpace="pre-line"`, and `renderWithBreakMarkers` decorates each
  // break with a non-selectable marker at render time.
  const formatted =
    raw === null ? { text: "" } : formatPreview(raw, { maxChars: 200, newlines: "preserve" });
  return {
    text: formatted.text,
    isChat: parsed?.isChat ?? false,
    isTool: parsed?.isTool ?? false,
    media: rowMediaFromRefs(refs) ?? collectRowMedia(raw),
  };
}

const CompactIOPreview: React.FC<IOPreviewProps & { placeholders: MissingPlaceholderSides }> = ({
  input,
  output,
  inputMediaRefs,
  outputMediaRefs,
  placeholders,
}) => {
  const tokens = useDensityTokens();
  // Cache the parse work per row: without this a density flip (a store
  // subscription every visible cell holds) re-parses every row's IO.
  const inputRow = useMemo(
    () => (input !== null ? buildRow(input, inputMediaRefs) : null),
    [input, inputMediaRefs],
  );
  const outputRow = useMemo(
    () => (output !== null ? buildRow(output, outputMediaRefs) : null),
    [output, outputMediaRefs],
  );
  return (
    <VStack align="start" gap={0.5} fontFamily="mono">
      {inputRow && <CompactRow row={inputRow} fontSize={tokens.ioFontSize} direction="input" />}
      {placeholders.input && <CompactMissingRow direction="input" fontSize={tokens.ioFontSize} />}
      {outputRow && <CompactRow row={outputRow} fontSize={tokens.ioFontSize} direction="output" />}
      {placeholders.output && <CompactMissingRow direction="output" fontSize={tokens.ioFontSize} />}
    </VStack>
  );
};

/**
 * Muted stand-in for a side that was never recorded — same geometry as a
 * CompactRow so the surviving side doesn't jump, copy matching the drawer
 * summary's MissingIORow.
 */
const CompactMissingRow: React.FC<{
  direction: "input" | "output";
  fontSize: string;
}> = ({ direction, fontSize }) => (
  <HStack gap={1} width="full" overflow="hidden" align="flex-start">
    <Flex align="center" gap={1} flexShrink={0} paddingTop="0.5">
      <Icon boxSize="10px" color="fg.subtle">
        {direction === "input" ? <ArrowUp /> : <ArrowDown />}
      </Icon>
    </Flex>
    <Text
      data-testid={`io-preview-missing-${direction}`}
      fontSize={fontSize}
      color="fg.subtle"
      fontStyle="italic"
    >
      No {direction} recorded
    </Text>
  </HStack>
);

interface CompactRowProps {
  row: { text: string; isChat: boolean; isTool: boolean; media: RowMedia };
  fontSize: string;
  direction: "input" | "output";
}

// Input reads blue, output green, in both densities. Light mode takes the saturated
// `*.solid` step the sidebar origin dots use; dark mode keeps `*.fg`, which reads on dark.
const IO_ACCENT = {
  input: { base: "blue.solid", _dark: "blue.fg" },
  output: { base: "green.solid", _dark: "green.fg" },
} as const;

const CompactRow: React.FC<CompactRowProps> = ({ row, fontSize, direction }) => {
  const isInput = direction === "input";
  const accent = IO_ACCENT[direction];
  const textColor = isInput ? "fg.muted" : "fg.subtle";

  return (
    <HStack gap={1} width="full" overflow="hidden" align="flex-start">
      {/* Removed the dashed vertical bar that used to sit before the
          arrow icon — it read as visual noise and didn't add an
          alignment cue the row tint isn't already providing. */}
      <Flex align="center" gap={1} flexShrink={0} paddingTop="0.5">
        <Icon boxSize="10px" color={accent}>
          {isInput ? <ArrowUp /> : <ArrowDown />}
        </Icon>
        <RoleIcon row={row} color={accent} direction={direction} />
        <RowMediaIndicators media={row.media} />
      </Flex>
      <VStack align="start" gap={1} flex={1} minWidth={0}>
        {/* Preserve real newlines coming through formatPreview (the row text
            used to inline-render `↵` glyphs — now wraps onto a real second
            line). Capped at 2 lines so the preview stays compact in the
            table. */}
        <ClampedPreviewText
          text={row.text}
          fontSize={fontSize}
          color={textColor}
          fontStyle="italic"
          fontWeight="normal"
        />
        {row.media.imageSrc && <RowThumbnail src={row.media.imageSrc} height="36px" />}
      </VStack>
    </HStack>
  );
};

const RoleIcon: React.FC<{
  row: { isChat: boolean; isTool: boolean };
  color: string | { base: string; _dark: string };
  direction: "input" | "output";
}> = ({ row, color, direction }) => {
  if (direction === "input") {
    return row.isChat ? (
      <Icon boxSize="10px" color={color}>
        <User />
      </Icon>
    ) : null;
  }
  if (row.isTool) {
    return (
      <Icon boxSize="10px" color={color}>
        <Wrench />
      </Icon>
    );
  }
  if (row.isChat) {
    return (
      <Icon boxSize="10px" color={color}>
        <Bot />
      </Icon>
    );
  }
  return null;
};

const ComfortableIOPreview: React.FC<
  IOPreviewProps & { placeholders: MissingPlaceholderSides }
> = ({ input, output, inputMediaRefs, outputMediaRefs, placeholders }) => {
  const inputRow = useMemo(
    () =>
      input !== null
        ? {
            text: formatPreview(input, { maxChars: 200, newlines: "preserve" }).text,
            media: rowMediaFromRefs(inputMediaRefs) ?? collectRowMedia(input),
          }
        : null,
    [input, inputMediaRefs],
  );
  const outputRow = useMemo(
    () =>
      output !== null
        ? {
            text: formatPreview(output, { maxChars: 200, newlines: "preserve" }).text,
            media: rowMediaFromRefs(outputMediaRefs) ?? collectRowMedia(output),
          }
        : null,
    [output, outputMediaRefs],
  );
  return (
    <VStack align="stretch" gap={2}>
      {inputRow && (
        <ComfortableRow
          direction="input"
          textColor="fg.muted"
          text={inputRow.text}
          media={inputRow.media}
        />
      )}
      {placeholders.input && <ComfortableMissingRow direction="input" />}
      {outputRow && (
        <ComfortableRow
          direction="output"
          textColor="fg"
          text={outputRow.text}
          media={outputRow.media}
        />
      )}
      {placeholders.output && <ComfortableMissingRow direction="output" />}
    </VStack>
  );
};

/**
 * "Input" / "Output" as a bold monospace word in its accent colour, in a fixed-width column
 * so the preview values line up. A missing side stays muted.
 */
const ComfortableLabel: React.FC<{ direction: "input" | "output"; muted?: boolean }> = ({
  direction,
  muted = false,
}) => (
  <Text
    textStyle="sm"
    fontFamily="mono"
    fontWeight="semibold"
    flexShrink={0}
    width={COMFORTABLE_LABEL_WIDTH}
    color={muted ? "fg.subtle" : IO_ACCENT[direction]}
    data-testid={`io-preview-label-${direction}`}
  >
    {direction === "input" ? "Input" : "Output"}
  </Text>
);

const ComfortableMissingRow: React.FC<{ direction: "input" | "output" }> = ({ direction }) => (
  <HStack align="flex-start" gap={2}>
    <ComfortableLabel direction={direction} muted />
    <Text
      data-testid={`io-preview-missing-${direction}`}
      textStyle="sm"
      color="fg.subtle"
      fontStyle="italic"
    >
      No {direction} recorded
    </Text>
  </HStack>
);

const ComfortableRow: React.FC<{
  direction: "input" | "output";
  textColor: string;
  text: string;
  media: RowMedia;
}> = ({ direction, textColor, text, media }) => (
  <HStack align="flex-start" gap={2}>
    <ComfortableLabel direction={direction} />
    <VStack align="start" gap={1.5} flex={1} minWidth={0}>
      <HStack width="full" gap={1} align="flex-start">
        <RowMediaIndicators media={media} />
        <ClampedPreviewText text={text} textStyle="sm" color={textColor} />
      </HStack>
      {media.imageSrc && <RowThumbnail src={media.imageSrc} height="48px" />}
    </VStack>
  </HStack>
);
