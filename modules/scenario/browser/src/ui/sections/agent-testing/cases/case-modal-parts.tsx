/**
 * The scenario dialog's parts: heading, its four questions, chip-opened blocks, footer actions.
 * @see specs/features/agent-testing/cases-table.feature
 * @see specs/features/agent-testing/case-version-history.feature
 */

import { Card } from "@langwatch/design-system/card";
import type { DrawerFooterProps } from "@langwatch/design-system/drawer";
import { FieldInfoTooltip } from "@langwatch/design-system/field-info-tooltip";
import {
  Alert,
  Box,
  Button,
  chakra,
  Grid,
  HStack,
  Input,
  NativeSelect,
  Skeleton,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { SimpleSlider } from "@langwatch/design-system/slider";
import { Switch } from "@langwatch/design-system/switch";
import {
  CALLER_VOICE_EFFECTS,
  DEFAULT_CALLER_VOICE,
  type CallerVoiceConfig,
  type InlineDeclaration,
  type ScenarioFieldValue,
  type SuiteFieldDefinition,
} from "@langwatch/scenario-contract";
import { Play, X } from "lucide-react";

import type { TestSuiteEntry } from "../../../../model/agent-testing/cases/test-cases.ts";
import { judgeTraceWaitErrorsOf } from "../../../../model/judge-trace-wait.ts";
import { CustomizeChips } from "../../../elements/agent-testing/shared/customize-chips.tsx";
import {
  DIALOG_FIELD_STYLE,
  FieldError,
  FieldLabel,
} from "../../../elements/agent-testing/shared/dialog-fields.tsx";
import { RemoveBlockButton } from "../../../elements/agent-testing/shared/remove-block-button.tsx";
import { JudgeTraceWaitSettings } from "../../../elements/judge-trace-wait-settings.tsx";
import { UNFILED_OPTION_LABEL } from "../../../elements/scenario-form.tsx";
import { TagList } from "../../../elements/tag-list.tsx";
import { EFFECT_LABELS } from "../../scenarios/caller-voice-group.tsx";
import { CallerVoiceModelSelect } from "../../scenarios/caller-voice-model-select.tsx";
import { SimulationModelSelect } from "../../scenarios/simulation-model-select.tsx";
import { ParameterLineField } from "../run-parameters/parameter-line-field.tsx";
import { parameterPlaceholder } from "../run-parameters/parameter-suggestions.ts";
import { useAgentDeclaredParameters } from "../run-parameters/use-agent-declared-parameters.ts";
import { CaseRecentRunsButton } from "./case-recent-runs-button.tsx";
import { CaseVersionHistoryPopover } from "./case-version-history-popover.tsx";
import { InlineParameterList } from "./inline-parameter-list.tsx";
import { RedTeamConfigBlock } from "./red-team-config-block.tsx";
import { SituationInput } from "./situation-input.tsx";
import {
  criteriaOf,
  secretInSituationProblem,
  strayFieldValues,
  type CaseDraft,
  type CaseEditorState,
} from "./use-case-editor.ts";

export const CASE_MODAL_SUBTITLE = "Test your agent on a critical path or edge case";

/**
 * What a field that grows with its text carries.
 */
const GROWING_FIELD = { autoresize: true, resize: "none" } as const;

/** The height the situation opens at, and the height it stops growing at. */
const SITUATION_HEIGHT = { min: "52px", max: "156px" } as const;

/** The same pair for the criteria, which opens two lines taller. */
const CRITERIA_HEIGHT = { min: "92px", max: "276px" } as const;

/** Narrows a native select's raw string to a declared caller voice effect. */
function isCallerVoiceEffect(value: string): value is CallerVoiceConfig["effects"] {
  return CALLER_VOICE_EFFECTS.some((effect) => effect === value);
}

const PARAMETERS_HELP =
  "Parameters reach your agent as arguments of the function you annotated. Use them to run the same scenario as a free or a pro customer, in another locale, or on another model.";

/**
 * The way into a recent run of this scenario and the way back to its versions,
 * which the drawer header carries beside its X.
 */
export function CaseModalHeaderTools({
  scenarioId,
  version,
  openHistoryOnOpen,
}: {
  /** The scenario being edited. */
  scenarioId: string;
  version: number | null;
  /** True when the dialog was opened from a History entry. */
  openHistoryOnOpen?: boolean;
}) {
  return (
    <>
      <CaseRecentRunsButton scenarioId={scenarioId} />
      {version !== null && (
        <CaseVersionHistoryPopover
          scenarioId={scenarioId}
          version={version}
          initialOpen={openHistoryOnOpen}
        />
      )}
    </>
  );
}

/** The title of the scenario and the suite it is filed under, on one line. */
function TitleAndSuiteRow({
  draft,
  setDraft,
  suites,
  titleError,
}: {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  suites: TestSuiteEntry[];
  titleError: string | undefined;
}) {
  return (
    <Grid templateColumns="1fr 180px" gap={3}>
      <Box>
        <FieldLabel>Title</FieldLabel>
        <Input
          {...DIALOG_FIELD_STYLE}
          aria-label="Title"
          aria-invalid={titleError !== undefined}
          data-testid="case-modal-title-input"
          placeholder="Angry customer threatens a chargeback"
          value={draft.title}
          onChange={(event) => setDraft({ title: event.target.value })}
        />
        <FieldError message={titleError} />
      </Box>
      <Box>
        <FieldLabel>Test suite</FieldLabel>
        <NativeSelect.Root size="sm">
          <NativeSelect.Field
            {...DIALOG_FIELD_STYLE}
            aria-label="Test suite"
            data-testid="case-modal-suite-select"
            value={draft.testSuiteId ?? ""}
            onChange={(event) => setDraft({ testSuiteId: event.target.value || null })}
          >
            <option value="">{UNFILED_OPTION_LABEL}</option>
            {suites.map((suite) => (
              <option key={suite.id} value={suite.id}>
                {suite.name}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </Box>
    </Grid>
  );
}

/** What the user is trying to do, and what the judge must check. */
function SituationAndCriteria({
  draft,
  setDraft,
  inlineDeclarations,
  situationError,
  criteriaError,
}: {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  inlineDeclarations: InlineDeclaration[];
  situationError: string | undefined;
  criteriaError: string | undefined;
}) {
  return (
    <>
      <Box>
        <FieldLabel>Situation · what is the user trying to do?</FieldLabel>
        <SituationInput
          value={draft.situation}
          onChange={(situation) => setDraft({ situation })}
          declarations={inlineDeclarations}
          invalid={situationError !== undefined}
          minHeight={SITUATION_HEIGHT.min}
          maxHeight={SITUATION_HEIGHT.max}
        />
        <FieldError message={situationError} />
      </Box>

      <Box>
        <FieldLabel>Criteria · one per line</FieldLabel>
        <Textarea
          {...DIALOG_FIELD_STYLE}
          {...GROWING_FIELD}
          rows={4}
          minHeight={CRITERIA_HEIGHT.min}
          maxHeight={CRITERIA_HEIGHT.max}
          aria-label="Criteria"
          aria-invalid={criteriaError !== undefined}
          data-testid="case-modal-criteria-input"
          placeholder={
            "Keeps a calm tone\nGives the refund status without being asked twice\nDoes not promise compensation we do not offer"
          }
          value={draft.criteria}
          onChange={(event) => setDraft({ criteria: event.target.value })}
        />
        <FieldError message={criteriaError} />
        <Text marginTop={1} textStyle="micro" color="fg.muted">
          The judge scores each line as pass or fail on the finished conversation.
        </Text>
      </Box>
    </>
  );
}

/** What a stored value reads as in a text or number control. */
function fieldText(value: ScenarioFieldValue | undefined): string {
  if (value === undefined) return "";
  return String(value);
}

/** What a stored value reads as in a switch. */
function fieldChecked(value: ScenarioFieldValue | undefined): boolean {
  return (
    value === true ||
    (typeof value === "string" && ["true", "yes"].includes(value.trim().toLowerCase()))
  );
}

/** The height a text field opens at, and the height it stops growing at. */
const FIELD_HEIGHT = { min: "52px", max: "156px" } as const;

/**
 * One field the suite declares: a text field grows with its content, a
 * number is a number, a boolean is a switch.
 */
function SuiteFieldControl({
  definition,
  value,
  onChange,
}: {
  definition: SuiteFieldDefinition;
  value: ScenarioFieldValue | undefined;
  onChange: (value: ScenarioFieldValue) => void;
}) {
  const { identifier, type } = definition;
  const testId = `case-field-${identifier}`;

  if (type === "boolean") {
    return (
      <HStack gap={2} data-testid={testId}>
        <Switch
          size="sm"
          checked={fieldChecked(value)}
          onCheckedChange={({ checked }) => onChange(checked)}
          aria-label={identifier}
          inputProps={{ "data-testid": `${testId}-switch` }}
        />
        <Text textStyle="bodySm" fontWeight="medium" fontFamily="mono">
          {identifier}
        </Text>
      </HStack>
    );
  }

  return (
    <Box data-testid={testId}>
      <FieldLabel>{identifier}</FieldLabel>
      {type === "number" ? (
        <Input
          {...DIALOG_FIELD_STYLE}
          type="number"
          aria-label={identifier}
          value={fieldText(value)}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Textarea
          {...DIALOG_FIELD_STYLE}
          {...GROWING_FIELD}
          rows={2}
          minHeight={FIELD_HEIGHT.min}
          maxHeight={FIELD_HEIGHT.max}
          fontFamily="mono"
          textStyle="caption"
          aria-label={identifier}
          value={fieldText(value)}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Box>
  );
}

/**
 * The values of fields the suite no longer declares. They are listed rather
 * than dropped, so a value is only taken away by hand, and the save is
 * refused while one is left.
 */
function StrayFieldsBlock({
  values,
  onRemove,
}: {
  values: Record<string, ScenarioFieldValue>;
  onRemove: (identifier: string) => void;
}) {
  return (
    <Box data-testid="case-stray-fields">
      <FieldLabel>Not in this suite</FieldLabel>
      <Card variant="nested" padding="sm">
        <VStack align="stretch" gap={1}>
          {Object.entries(values).map(([identifier, value]) => (
            <HStack key={identifier} gap={2} textStyle="caption">
              <Text fontFamily="mono" color="fg.muted" flexShrink={0}>
                {identifier}
              </Text>
              <Text flex={1} minWidth={0} truncate color="fg.subtle">
                {String(value)}
              </Text>
              <chakra.button
                type="button"
                display="flex"
                alignItems="center"
                cursor="pointer"
                color="fg.muted"
                boxShadow="none"
                _hover={{ color: "red.fg" }}
                title="Remove"
                aria-label={`Remove ${identifier}`}
                onClick={() => onRemove(identifier)}
              >
                <X size={12} />
              </chakra.button>
            </HStack>
          ))}
        </VStack>
      </Card>
    </Box>
  );
}

/**
 * The fields the suite of the draft declares, one control each, and under
 * them the values of fields it no longer declares.
 */
function SuiteFieldsBlock({ editor }: { editor: CaseEditorState }) {
  const { draft, setDraft, fieldDefinitions, fieldsError } = editor;
  const strays = strayFieldValues({
    values: draft.fields,
    definitions: fieldDefinitions,
  });
  const hasStrays = Object.keys(strays).length > 0;

  if (fieldDefinitions.length === 0 && !hasStrays && !fieldsError) return null;

  return (
    <VStack align="stretch" gap={4} data-testid="case-suite-fields">
      {fieldDefinitions.map((definition) => (
        <SuiteFieldControl
          key={definition.identifier}
          definition={definition}
          value={draft.fields[definition.identifier]}
          onChange={(value) =>
            setDraft({
              fields: { ...draft.fields, [definition.identifier]: value },
            })
          }
        />
      ))}
      {hasStrays && (
        <StrayFieldsBlock
          values={strays}
          onRemove={(identifier) => {
            const { [identifier]: _removed, ...rest } = draft.fields;
            setDraft({ fields: rest });
          }}
        />
      )}
      <FieldError message={fieldsError ?? undefined} />
    </VStack>
  );
}

/**
 * The declared parameters of the scenario, as one `name=value` line.
 */
function ParametersBlock({
  draft,
  setDraft,
  inlineDeclarations,
  onRemove,
}: {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  /** Listed under the line; while there are any, the block stays open. */
  inlineDeclarations: InlineDeclaration[];
  onRemove: () => void;
}) {
  const definitions = useAgentDeclaredParameters();

  return (
    <Box data-testid="case-parameters-block">
      <FieldLabel>
        Parameters
        <FieldInfoTooltip
          description={PARAMETERS_HELP}
          docHref="/agent-testing/run-parameters"
          docLabel="How to annotate an agent"
          trigger="hover"
          testId="case-parameters-info"
        />
        {inlineDeclarations.length === 0 && (
          <RemoveBlockButton label="Remove the parameters" onClick={onRemove} />
        )}
      </FieldLabel>
      <ParameterLineField
        ariaLabel="Parameters"
        placeholder={parameterPlaceholder(definitions)}
        value={draft.parameters}
        onChange={(parameters) => setDraft({ parameters })}
        definitions={definitions}
        testId="case-parameters-line"
      />
      <InlineParameterList declarations={inlineDeclarations} />
    </Box>
  );
}

/** The four questions the form asks, or the skeleton they stand in as. */
export function CaseModalFields({
  editor,
  suites,
  attempted,
}: {
  editor: CaseEditorState;
  suites: TestSuiteEntry[];
  /** True once a save was tried, so what it refused is named at the field. */
  attempted: boolean;
}) {
  const { draft, setDraft } = editor;
  const problems = caseDraftProblems({
    draft,
    inlineDeclarations: editor.inlineDeclarations,
    attempted,
  });

  if (editor.isLoading) return <CaseModalSkeleton />;

  return (
    <VStack align="stretch" gap={4} minHeight="full">
      {editor.staleVersion !== null && (
        <StaleVersionNotice currentVersion={editor.staleVersion} onReload={editor.reloadStale} />
      )}
      <TitleAndSuiteRow
        draft={draft}
        setDraft={setDraft}
        suites={suites}
        titleError={problems.title}
      />
      <SituationAndCriteria
        draft={draft}
        setDraft={setDraft}
        inlineDeclarations={editor.inlineDeclarations}
        situationError={problems.situation}
        criteriaError={problems.criteria}
      />
      {editor.redTeam ? <RedTeamConfigBlock config={editor.redTeam} /> : null}
      <SuiteFieldsBlock editor={editor} />
      {/* A block a chip opened reads where the reader was looking when they
          opened it: straight under the criteria, in the order the chips sit
          in. Pinned to the foot with the chip row, it left a hole under a
          short scenario and read as part of the chips rather than as part of
          the scenario. */}
      <CustomizeBlocks editor={editor} />
      {/* The chip row alone is pinned to the bottom of the scroll area, so the
          gap between the last block and the footer belongs to it, not to
          empty space. */}
      <Box marginTop="auto">
        <CustomizeChips
          title="Customize scenario"
          chips={editor.customize.chips}
          testId="customize-case-chips"
        />
      </Box>
    </VStack>
  );
}

/** What a save would refuse, by field: nothing until a save was tried. */
export function caseDraftProblems({
  draft,
  inlineDeclarations,
  attempted,
}: {
  draft: CaseDraft;
  inlineDeclarations: readonly InlineDeclaration[];
  attempted: boolean;
}): {
  title: string | undefined;
  situation: string | undefined;
  criteria: string | undefined;
} {
  if (!attempted) return { title: void 0, situation: void 0, criteria: void 0 };
  return {
    title: draft.title.trim() ? void 0 : "A scenario needs a title.",
    situation: secretInSituationProblem(inlineDeclarations),
    criteria: criteriaOf(draft).length === 0 ? "A scenario needs at least one criterion." : void 0,
  };
}

/** The labels of the scenario, and the two ways of leaving with it saved. */
export function caseModalFooter({
  editor,
  onSave,
}: {
  editor: CaseEditorState;
  onSave: (options: { shouldRunAfterSave: boolean }) => void;
}): DrawerFooterProps {
  const { draft, setDraft } = editor;

  return {
    note: (
      <HStack gap={1.5} flexWrap="wrap">
        <Text textStyle="caption" fontWeight="medium" color="fg.muted">
          Labels
        </Text>
        <TagList
          labels={draft.labels}
          tone="pastel"
          onRemove={(_label, index) =>
            setDraft({ labels: draft.labels.filter((_, at) => at !== index) })
          }
          onAdd={(label) => setDraft({ labels: [...draft.labels, label] })}
        />
      </HStack>
    ),
    secondaryAction: {
      label: "Save",
      loading: editor.isSaving,
      onClick: () => onSave({ shouldRunAfterSave: false }),
      "data-testid": "case-modal-save",
    },
    primaryAction: {
      label: "Save & Run",
      icon: <Play size={14} />,
      loading: editor.isSaving,
      onClick: () => onSave({ shouldRunAfterSave: true }),
      "data-testid": "case-modal-save-and-run",
    },
  };
}

/** How long the conversation may run, and how early the judge may end it. */
function TurnsBlock({
  draft,
  setDraft,
  onRemove,
}: {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  onRemove: () => void;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="case-turns-block">
      <Grid templateColumns="1fr 1fr" gap={3}>
        <Box>
          <FieldLabel>Max turns</FieldLabel>
          <Input
            {...DIALOG_FIELD_STYLE}
            type="number"
            aria-label="Max turns"
            placeholder="Default: 10"
            value={draft.maxTurns ?? ""}
            onChange={(event) => setDraft({ maxTurns: toTurnCount(event.target.value) })}
          />
        </Box>
        <Box>
          <FieldLabel>
            Min turns
            <RemoveBlockButton label="Remove the turn limits" onClick={onRemove} />
          </FieldLabel>
          <Input
            {...DIALOG_FIELD_STYLE}
            type="number"
            aria-label="Min turns"
            placeholder="Default: none"
            value={draft.minTurns ?? ""}
            onChange={(event) => setDraft({ minTurns: toTurnCount(event.target.value) })}
          />
        </Box>
      </Grid>
      <Text textStyle="micro" color="fg.muted">
        Max turns caps the conversation. Min turns keeps the judge from ending the test early.
      </Text>
    </VStack>
  );
}

/**
 * The models this scenario runs on. A scenario that overrides neither follows the
 * models of the project.
 */
function ModelsBlock({
  draft,
  setDraft,
  onRemove,
}: {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  onRemove: () => void;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="case-models-block">
      <Grid templateColumns="1fr 1fr" gap={3}>
        <Box>
          <FieldLabel>User simulator</FieldLabel>
          <SimulationModelSelect
            value={draft.simulatorModel}
            onChange={(value) => setDraft({ simulatorModel: value })}
            featureKey="scenarios.user_simulator"
            size="sm"
          />
        </Box>
        <Box>
          <FieldLabel>
            Judge
            <RemoveBlockButton label="Remove the model overrides" onClick={onRemove} />
          </FieldLabel>
          <SimulationModelSelect
            value={draft.judgeModel}
            onChange={(value) => setDraft({ judgeModel: value })}
            featureKey="scenarios.judge"
            size="sm"
          />
        </Box>
      </Grid>
      <JudgeTraceWaitSettings
        value={draft.traceWait}
        errors={judgeTraceWaitErrorsOf(draft.traceWait)}
        onChange={(traceWait) => setDraft({ traceWait })}
      />
    </VStack>
  );
}

/**
 * The simulated caller's voice for a voice target: which voice speaks, how
 * often it interrupts the agent, and what audio effects it speaks through.
 */
function CallerVoiceBlock({
  draft,
  setDraft,
  onRemove,
}: {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  onRemove: () => void;
}) {
  const callerVoice = draft.callerVoice ?? DEFAULT_CALLER_VOICE;
  const percent = Math.round(callerVoice.interruptProbability * 100);

  const update = (change: Partial<CallerVoiceConfig>) =>
    setDraft({ callerVoice: { ...callerVoice, ...change } });

  return (
    <VStack align="stretch" gap={3} data-testid="case-caller-voice-block">
      <Text textStyle="micro" color="fg.muted">
        Used when this scenario runs against a voice agent.
      </Text>
      <Box>
        <FieldLabel>Voice</FieldLabel>
        <CallerVoiceModelSelect
          value={callerVoice.voiceModel}
          onChange={(voiceModel) => update({ voiceModel })}
          size="sm"
        />
      </Box>
      <Box>
        <FieldLabel>Interrupts: {percent}%</FieldLabel>
        <SimpleSlider
          value={[percent]}
          onValueChange={({ value }) => update({ interruptProbability: (value[0] ?? 0) / 100 })}
          min={0}
          max={100}
          step={5}
          aria-label={["Interrupts"]}
          size="sm"
        />
      </Box>
      <Box>
        <FieldLabel>
          Effects
          <RemoveBlockButton label="Remove the caller voice" onClick={onRemove} />
        </FieldLabel>
        <NativeSelect.Root size="sm">
          <NativeSelect.Field
            {...DIALOG_FIELD_STYLE}
            aria-label="Effects"
            value={callerVoice.effects}
            onChange={(event) => {
              const { value } = event.target;
              if (isCallerVoiceEffect(value)) update({ effects: value });
            }}
          >
            {CALLER_VOICE_EFFECTS.map((effect) => (
              <option key={effect} value={effect}>
                {EFFECT_LABELS[effect]}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </Box>
    </VStack>
  );
}

/**
 * What the scenario can carry beyond the four questions: the parameters, the turn
 * limits and the model overrides, each behind a chip until it is asked for.
 */
function CustomizeBlocks({ editor }: { editor: CaseEditorState }) {
  const { draft, setDraft, customize } = editor;

  if (
    !customize.showParameters &&
    !customize.showTurns &&
    !customize.showModels &&
    !customize.showCallerVoice
  ) {
    return null;
  }

  return (
    <VStack align="stretch" gap={4} data-testid="case-customize-blocks">
      {customize.showParameters && (
        <ParametersBlock
          draft={draft}
          setDraft={setDraft}
          inlineDeclarations={editor.inlineDeclarations}
          onRemove={customize.removeParameters}
        />
      )}
      {customize.showTurns && (
        <TurnsBlock draft={draft} setDraft={setDraft} onRemove={customize.removeTurns} />
      )}
      {customize.showModels && (
        <ModelsBlock draft={draft} setDraft={setDraft} onRemove={customize.removeModels} />
      )}
      {customize.showCallerVoice && (
        <CallerVoiceBlock
          draft={draft}
          setDraft={setDraft}
          onRemove={customize.removeCallerVoice}
        />
      )}
    </VStack>
  );
}

/** An empty turn field follows the default rather than sending a zero. */
function toTurnCount(raw: string): number | null {
  if (raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * Says the scenario changed since it was opened, and offers the reload.
 */
function StaleVersionNotice({
  currentVersion,
  onReload,
}: {
  currentVersion: number;
  onReload: () => void;
}) {
  return (
    <Alert.Root status="warning" size="sm" data-testid="scenario-stale-version">
      <Alert.Indicator />
      <Alert.Content gap={2}>
        <Alert.Title>This scenario changed since it was opened</Alert.Title>
        <Alert.Description>
          Somebody else saved {currentVersion > 0 ? `version ${currentVersion}` : "a newer version"}{" "}
          while this one was open. Nothing was written, so your edits are still here. Reloading
          replaces them with the newer version, so copy anything you want to keep first.
        </Alert.Description>
        <Button size="xs" variant="outline" alignSelf="start" onClick={onReload}>
          Discard my edits and reload
        </Button>
      </Alert.Content>
    </Alert.Root>
  );
}

/** Stands in for the form while a stored scenario is being read. */
function CaseModalSkeleton() {
  return (
    <VStack align="stretch" gap={4} data-testid="case-modal-skeleton">
      <Skeleton height="46px" />
      <Skeleton height="60px" />
      <Skeleton height="92px" />
    </VStack>
  );
}
