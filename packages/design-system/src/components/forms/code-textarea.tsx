import { Box, chakra, useFieldContext } from "@chakra-ui/react";
import React from "react";

import {
  splitCodeLines,
  tokeniseCode,
  type CodeLanguage,
  type CodeToken,
  type CodeTokenKind,
} from "./code-tokens.ts";

export type { CodeLanguage };
export type CodeLineTone = "orange" | "blue" | "green" | "red" | "purple";

export interface CodeTextareaProps extends Omit<
  React.TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "onChange" | "children" | "style" | "rows"
> {
  value: string;
  onChange: (value: string) => void;
  /** Which highlighting to draw; `plain` draws none. Defaults to `plain`. */
  language?: CodeLanguage;
  /** The fewest rows the box shows, however short the text. Defaults to 4. */
  minLines?: number;
  /** Tints whole lines, e.g. the lines a query reads variables from. */
  lineTone?: (line: string, index: number) => CodeLineTone | undefined;
  invalid?: boolean;
}

const TOKEN_STYLE: Record<Exclude<CodeTokenKind, "plain">, Record<string, string>> = {
  variable: {
    color: "orange.fg",
    background: "orange.subtle",
    fontWeight: "600",
    borderRadius: "4px",
    outline: "2px solid",
    outlineColor: "orange.subtle",
  },
  keyword: { color: "purple.fg", fontWeight: "600" },
  comment: { color: "fg.subtle" },
  string: { color: "green.fg" },
};

/** Shared by the mirror and the textarea, so every glyph lands in the same place. */
const TEXT = {
  fontFamily: "mono",
  fontSize: "12px",
  lineHeight: "18px",
  letterSpacing: "normal",
  fontVariantLigatures: "none",
  fontVariantNumeric: "normal",
  tabSize: 4,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  wordBreak: "normal",
} as const;

const PAD_Y = "8px";
const PAD_X = "12px";
const GUTTER = "28px";
const GUTTER_GAP = "10px";
const ZERO_WIDTH_SPACE = "​";

function LineContent({ tokens }: { tokens: readonly CodeToken[] }) {
  if (tokens.length === 0) return ZERO_WIDTH_SPACE;
  return tokens.map((token, index) =>
    token.kind === "plain" ? (
      <React.Fragment key={index}>{token.text}</React.Fragment>
    ) : (
      <Box as="span" key={index} data-token={token.kind} {...TOKEN_STYLE[token.kind]}>
        {token.text}
      </Box>
    ),
  );
}

function CodeLine({
  number,
  tokens,
  tone,
}: {
  number: number | undefined;
  tokens: readonly CodeToken[];
  tone: CodeLineTone | undefined;
}) {
  const tint = tone ? `${tone}.solid/10` : undefined;
  return (
    <>
      <Box
        data-line-number={number}
        textAlign="right"
        color="fg.subtle"
        opacity={0.7}
        userSelect="none"
        background={tint}
        {...TEXT}
        whiteSpace="nowrap"
      >
        {number ?? ZERO_WIDTH_SPACE}
      </Box>
      <Box data-code-line={number} data-tone={tone} background={tint} minWidth={0} {...TEXT}>
        <LineContent tokens={tokens} />
      </Box>
    </>
  );
}

const Textarea = chakra("textarea");

/**
 * An editable code box: a line-number gutter, syntax colours and optional tinted lines over a
 * real textarea. The textarea sits on the content column with transparent text; a mirror under
 * it draws the colours and drives the height, so long lines wrap and the box grows with them.
 */
export const CodeTextarea = React.forwardRef<HTMLTextAreaElement, CodeTextareaProps>(
  function CodeTextarea(
    { value, onChange, language = "plain", minLines = 4, lineTone, invalid, ...textareaProps },
    ref,
  ) {
    const lines = splitCodeLines({ tokens: tokeniseCode({ code: value, language }) });
    const rawLines = value.split("\n");
    const padding = Math.max(0, minLines - lines.length);
    const field = useFieldContext();
    const fieldProps = field?.getTextareaProps() ?? {};
    const disabled = Boolean(textareaProps.disabled ?? fieldProps.disabled);

    return (
      <Box
        position="relative"
        borderWidth="1px"
        borderStyle="solid"
        borderColor={invalid ? "border.error" : "transparent"}
        borderRadius="lg"
        background="bg.muted"
        paddingY={PAD_Y}
        paddingX={PAD_X}
        opacity={disabled ? 0.6 : 1}
        cursor={disabled ? "not-allowed" : "text"}
        _focusWithin={{
          borderColor: invalid ? "border.error" : "orange.solid",
          boxShadow: `0 0 0 1px var(--chakra-colors-${invalid ? "border-error" : "orange-solid"})`,
        }}
      >
        <Box
          aria-hidden="true"
          display="grid"
          gridTemplateColumns={`${GUTTER} minmax(0, 1fr)`}
          columnGap={GUTTER_GAP}
          color="fg"
        >
          {lines.map((tokens, index) => (
            <CodeLine
              key={index}
              number={index + 1}
              tokens={tokens}
              tone={lineTone?.(rawLines[index] ?? "", index)}
            />
          ))}
          {Array.from({ length: padding }, (_, index) => (
            <CodeLine key={`pad-${index}`} number={undefined} tokens={[]} tone={undefined} />
          ))}
        </Box>
        <Textarea
          ref={ref}
          {...fieldProps}
          {...textareaProps}
          value={value}
          onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value)}
          aria-invalid={invalid ? true : textareaProps["aria-invalid"]}
          position="absolute"
          top={0}
          left={`calc(${PAD_X} + ${GUTTER} + ${GUTTER_GAP})`}
          height="100%"
          width={`calc(100% - ${PAD_X} - ${GUTTER} - ${GUTTER_GAP})`}
          margin={0}
          paddingTop={PAD_Y}
          paddingBottom={PAD_Y}
          paddingLeft={0}
          paddingRight={PAD_X}
          border="none"
          outline="none"
          background="transparent"
          color="transparent"
          caretColor="fg"
          resize="none"
          overflow="hidden"
          appearance="none"
          cursor="inherit"
          {...TEXT}
          _placeholder={{ color: "fg.subtle" }}
          _selection={{ background: "blue.solid/25", color: "transparent" }}
        />
      </Box>
    );
  },
);
