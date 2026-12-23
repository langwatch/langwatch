import type {
  PiiNamedPattern,
  PiiReadAround,
  PiiReadAroundPattern,
} from "@langwatch/data-privacy-contract";
import { Code, Text, VStack } from "@langwatch/design-system/primitives";

const NAMED_LABELS: Record<PiiNamedPattern, string> = {
  sign_off: "Sign-offs",
  mail_header: "Email headers",
  greeting: "Greetings",
  contact_person: "Contact labels",
  initials: "Initials with a surname",
  full_name: "Capitalised full names",
};

const MODE_NOTES: Record<PiiReadAround["mode"], string> = {
  redact:
    "Deep detection reads only the text around these patterns. A name that never appears near one stays visible.",
  count: "We count what these patterns would match. What deep detection reads stays the same.",
};

/** The patterns deep detection reads around, read-only: LangWatch sets them, a save keeps them. */
export function PiiReadAroundNote({ readAround }: { readAround: PiiReadAround }) {
  return (
    <VStack gap={1.5} align="stretch" paddingLeft={6} data-testid="pii-read-around">
      <Text fontWeight="600" fontSize="xs">
        Patterns
      </Text>
      <Text fontSize="xs" color="fg.muted">
        {MODE_NOTES[readAround.mode]} Contact support to change them.
      </Text>
      <VStack as="ul" gap={1} align="start" listStyleType="none">
        {readAround.patterns.map((entry, index) => (
          <li key={index}>
            <PatternName entry={entry} />
          </li>
        ))}
      </VStack>
    </VStack>
  );
}

function PatternName({ entry }: { entry: PiiReadAroundPattern }) {
  if ("named" in entry) return <Text fontSize="xs">{NAMED_LABELS[entry.named]}</Text>;
  if (entry.label) return <Text fontSize="xs">{entry.label}</Text>;
  return (
    <Code size="sm" wordBreak="break-all" whiteSpace="normal">
      {entry.pattern}
    </Code>
  );
}
