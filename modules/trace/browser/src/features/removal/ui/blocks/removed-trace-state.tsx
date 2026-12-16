import { Link } from "@langwatch/browser-host/link";
import {
  Box,
  Button,
  Heading,
  HStack,
  Icon,
  IconButton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Archive, RotateCcw, Trash2, X } from "lucide-react";

import { formatDay, MEMBER_RESTORE_LINE } from "../../model/removal-copy.ts";

type RemovedTrace =
  | {
      state: "archived";
      removedAt: number | null;
      removedByName: string | null;
      eraseAt: number | null;
    }
  | { state: "deleted"; removedAt: number | null; requestHref: string | null };

function archivedSentence({
  removedAt,
  removedByName,
  eraseAt,
}: Extract<RemovedTrace, { state: "archived" }>): string {
  const who = removedByName ?? "An admin";
  const when = removedAt !== null ? ` on ${formatDay({ at: removedAt })}` : "";
  const erase =
    eraseAt !== null
      ? ` It is erased on ${formatDay({ at: eraseAt })}, when the project's retention ends.`
      : " It is erased when the project's retention ends.";
  return `${who} archived it${when}.${erase}`;
}

/** What a link to an archived or deleted trace shows instead of the trace. */
export function RemovedTraceState({
  traceId,
  trace,
  canRestore,
  restoring,
  onRestore,
  onClose,
}: {
  traceId: string;
  trace: RemovedTrace;
  canRestore: boolean;
  restoring: boolean;
  onRestore: () => void;
  onClose: () => void;
}) {
  const archived = trace.state === "archived";
  return (
    <VStack align="stretch" gap={0}>
      <HStack paddingX={4} paddingY={3} borderBottomWidth="1px" borderColor="border.muted">
        <Text textStyle="sm" color="fg.muted" fontFamily="mono" truncate flex={1}>
          {traceId}
        </Text>
        <IconButton size="xs" variant="ghost" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </HStack>
      <VStack
        gap={3}
        paddingX={8}
        paddingY={16}
        textAlign="center"
        maxWidth="420px"
        marginX="auto"
        data-testid={`removed-trace-${trace.state}`}
      >
        <Box
          padding={3}
          borderRadius="full"
          bg={archived ? "bg.muted" : "red.subtle"}
          color={archived ? "fg.muted" : "red.fg"}
        >
          <Icon as={archived ? Archive : Trash2} boxSize={5} />
        </Box>
        <Heading as="h3" textStyle="md" fontWeight="semibold">
          {archived ? "This trace is archived" : "This trace was deleted"}
        </Heading>
        <Text textStyle="sm" color="fg.muted">
          {trace.state === "archived"
            ? archivedSentence(trace)
            : `It was deleted forever${trace.removedAt !== null ? ` on ${formatDay({ at: trace.removedAt })}` : ""} and can't be shown or restored.`}
        </Text>
        {archived && (
          <Button
            size="sm"
            variant="outline"
            onClick={onRestore}
            disabled={!canRestore}
            loading={restoring}
          >
            <RotateCcw size={14} />
            Restore trace
          </Button>
        )}
        {archived && !canRestore && (
          <Text textStyle="xs" color="fg.muted">
            {MEMBER_RESTORE_LINE}
          </Text>
        )}
        {trace.state === "deleted" && trace.requestHref && (
          <Link href={trace.requestHref} textStyle="sm" color="blue.fg">
            See the request
          </Link>
        )}
      </VStack>
    </VStack>
  );
}
