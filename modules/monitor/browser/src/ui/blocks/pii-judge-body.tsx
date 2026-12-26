/**
 * How to judge for PII detection: the kinds of personal data to find and the confidence a finding
 * needs, on the LangWatch PII model (ADR-213), with a note on the project's PII redaction level.
 * @see modules/monitor/specs/online-evaluation-editor-pii.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import {
  Alert,
  Button,
  HStack,
  Input,
  SimpleGrid,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type { EvaluatorUnavailability } from "@langwatch/evaluation-contract";
import { useId, useState } from "react";

import type { PiiRedaction } from "../../behavior/use-pii-redaction.ts";
import {
  PII_ENTITY_CHOICES,
  piiRedactionNoteOf,
  withPiiEntityToggled,
  type PiiJudge,
} from "../../model/online-evaluation-pii.ts";
import { EditorRow, RowField } from "../elements/editor-row.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";

/** The kinds shown before "Show all kinds": the ones a new PII judge ticks. */
const COMMON_KINDS = 9;

function PiiKinds({ pii, onChange }: { pii: PiiJudge; onChange: (pii: PiiJudge) => void }) {
  const [isShowingAll, setShowingAll] = useState(false);
  const hiddenPicked = PII_ENTITY_CHOICES.slice(COMMON_KINDS).some(({ key }) =>
    pii.entities.includes(key),
  );
  const shown =
    isShowingAll || hiddenPicked ? PII_ENTITY_CHOICES : PII_ENTITY_CHOICES.slice(0, COMMON_KINDS);
  return (
    <VStack align="stretch" gap={2}>
      <SimpleGrid columns={{ base: 1, sm: 2 }} gapX={4} gapY={1.5}>
        {shown.map(({ key, label }) => (
          <Checkbox
            key={key}
            size="sm"
            checked={pii.entities.includes(key)}
            onCheckedChange={() => onChange(withPiiEntityToggled(pii, key))}
            data-testid={`pii-kind-${key}`}
          >
            {label}
          </Checkbox>
        ))}
      </SimpleGrid>
      {shown.length < PII_ENTITY_CHOICES.length && (
        <Button
          size="xs"
          variant="ghost"
          alignSelf="flex-start"
          onClick={() => setShowingAll(true)}
          data-testid="pii-show-all-kinds"
        >
          Show all kinds
        </Button>
      )}
    </VStack>
  );
}

function RedactionNote({
  redaction,
  dataPrivacyHref,
}: {
  redaction: PiiRedaction;
  dataPrivacyHref: string;
}) {
  const [isConfirming, setConfirming] = useState(false);
  if (redaction.status !== "ready") return null;
  const note = piiRedactionNoteOf(redaction.level);
  const link = (words: string) => (
    <MonitorLink href={dataPrivacyHref} color="fg.link" data-testid="pii-data-privacy-link">
      {words}
    </MonitorLink>
  );
  return (
    <Alert.Root
      status={note.tone === "on" ? "success" : "info"}
      size="sm"
      data-testid="pii-redaction-note"
      data-level={redaction.level}
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{note.title}</Alert.Title>
        <Alert.Description>
          {note.description}{" "}
          {note.tone === "offer" && !redaction.canManage && (
            <>Ask a project admin to turn it on in {link("Data privacy")}.</>
          )}
          {note.tone === "partial" && link("Change it in Data privacy")}
        </Alert.Description>
      </Alert.Content>
      {note.tone === "offer" && redaction.canManage && (
        <>
          <Button
            size="xs"
            variant="outline"
            loading={redaction.isTurningOn}
            onClick={() => setConfirming(true)}
            data-testid="pii-turn-on-redaction"
          >
            Turn on redaction
          </Button>
          <ConfirmDialog
            open={isConfirming}
            onClose={() => setConfirming(false)}
            title="Turn on PII redaction?"
            description="Essential redaction replaces emails, phone numbers, card numbers, IP addresses and national IDs with markers such as [EMAIL_ADDRESS] as traces arrive, at no cost. You can change the level in Data privacy."
            confirmLabel="Turn on redaction"
            tone="default"
            loading={redaction.isTurningOn}
            onConfirm={() => {
              setConfirming(false);
              redaction.turnOn();
            }}
          />
        </>
      )}
    </Alert.Root>
  );
}

export function PiiJudgeBody({
  pii,
  onChange,
  error,
  unavailable,
  redaction,
  dataPrivacyHref,
}: {
  pii: PiiJudge;
  onChange: (pii: PiiJudge) => void;
  error?: string | undefined;
  /** Why the PII model cannot run for this project, when it cannot. */
  unavailable?: EvaluatorUnavailability | undefined;
  redaction: PiiRedaction;
  dataPrivacyHref: string;
}) {
  const errorId = useId();
  return (
    <VStack align="stretch" gap={3} data-testid="pii-body">
      <EditorRow label="Model">
        <Text textStyle="sm" data-testid="pii-model">
          LangWatch PII model
        </Text>
      </EditorRow>
      {unavailable && (
        <Alert.Root status="warning" size="sm" data-testid="pii-unavailable">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{unavailable.reason}</Alert.Title>
            <Alert.Description>
              {unavailable.howToEnable}
              {unavailable.link && (
                <>
                  {" "}
                  <MonitorLink
                    href={unavailable.link.href}
                    color="fg.link"
                    data-testid="pii-unavailable-link"
                  >
                    {unavailable.link.label}
                  </MonitorLink>
                </>
              )}
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
      <EditorRow label="Look for">
        <VStack
          as="fieldset"
          align="stretch"
          gap={1}
          flex="1"
          border="none"
          padding={0}
          margin={0}
          minWidth={0}
          aria-label="Look for"
        >
          <PiiKinds pii={pii} onChange={onChange} />
          {error && (
            <Text id={errorId} textStyle="xs" color="fg.error">
              {error}
            </Text>
          )}
        </VStack>
      </EditorRow>
      <RowField label="Confidence">
        <HStack gap={2}>
          <Input
            size="sm"
            width="90px"
            type="number"
            step="0.05"
            min={0}
            max={1}
            aria-label="Minimum confidence"
            aria-describedby={error ? errorId : undefined}
            defaultValue={pii.minThreshold}
            onChange={(event) =>
              onChange({ ...pii, minThreshold: Number.parseFloat(event.target.value) })
            }
            data-testid="pii-threshold"
          />
          <Text textStyle="xs" color="fg.muted">
            A finding at or above this confidence fails the trace.
          </Text>
        </HStack>
      </RowField>
      <RedactionNote redaction={redaction} dataPrivacyHref={dataPrivacyHref} />
    </VStack>
  );
}
