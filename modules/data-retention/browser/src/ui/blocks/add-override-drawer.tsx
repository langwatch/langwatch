import {
  INDEFINITE_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  RETENTION_WEEK_DAYS,
  type ScopeAssignment,
} from "@langwatch/data-retention-contract";
import { Card } from "@langwatch/design-system/card";
import { Drawer } from "@langwatch/design-system/drawer";
import {
  Badge,
  Box,
  createListCollection,
  Field,
  HStack,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Select } from "@langwatch/design-system/select";
import { type Ref, type RefObject, useEffect, useRef, useState } from "react";

import {
  BILLED_LENGTH_LOCKED_NOTE,
  buildRetentionMenuItems,
  CUSTOM_PRESET_VALUE,
  DAYS_PER_UNIT,
  DEFAULT_RETENTION_PRESET_VALUE,
  INDEFINITE_PRESET_VALUE,
  LEGACY_PRESET_VALUE,
  RETENTION_PRESETS,
  retentionLengthBillsStorage,
  type RetentionUnit,
  retentionUnitCollection,
  SCOPE_ICON,
} from "../../model/retention-constants.ts";

/** A row the overflow menu's Edit action targets: a single scope's policy,
 *  prefilled into the drawer with the scope locked. */
export type RetentionEditTarget = {
  scope: ScopeAssignment;
  scopeName: string;
  retentionDays: number;
};

/** Map a stored day count back onto the drawer's controls. Stored values are
 *  week-aligned, so the custom fallback round-trips through whole weeks. A value
 *  the reader can't pick (indefinite for a non-admin, or one outside the custom
 *  range) maps to the read-only legacy option rather than being coerced. */
function initialRetentionState({
  days,
  isPlatformAdmin,
  maxRetentionDays,
}: {
  days: number;
  isPlatformAdmin: boolean;
  maxRetentionDays: number;
}): {
  preset: string;
  amount: string;
  unit: RetentionUnit;
} {
  if (days === INDEFINITE_RETENTION_DAYS) {
    return isPlatformAdmin
      ? { preset: INDEFINITE_PRESET_VALUE, amount: "", unit: "weeks" }
      : { preset: LEGACY_PRESET_VALUE, amount: "", unit: "weeks" };
  }
  if (days > maxRetentionDays) return { preset: LEGACY_PRESET_VALUE, amount: "", unit: "weeks" };
  const match = RETENTION_PRESETS.find((p) => p.days === days);
  if (match) return { preset: match.value, amount: "", unit: "weeks" };
  if (isCustomRetentionDays({ days, maxRetentionDays })) {
    return {
      preset: CUSTOM_PRESET_VALUE,
      amount: String(days / RETENTION_WEEK_DAYS),
      unit: "weeks",
    };
  }
  return { preset: LEGACY_PRESET_VALUE, amount: "", unit: "weeks" };
}

export function AddOverrideDrawer({
  open,
  onClose,
  available,
  currentProjectId,
  isPlatformAdmin,
  billedLocked = false,
  maxRetentionDays = MAX_RETENTION_DAYS,
  isSaving,
  onSave,
  editTarget,
  scopePicker,
}: {
  open: boolean;
  onClose: () => void;
  available: { projects: { id: string }[] };
  currentProjectId: string;
  isPlatformAdmin: boolean;
  /** The plan bills storage above 90 days and the reader lacks `subscription:manage`. */
  billedLocked?: boolean;
  /** The longest length the organization's plan may set. */
  maxRetentionDays?: number;
  isSaving: boolean;
  /** Saves the rule only; the page then offers to apply it to stored data. */
  onSave: (params: { scopes: ScopeAssignment[]; retentionDays: number }) => void;
  /** When set, the drawer edits this existing policy: the scope is locked and
   *  shown read-only, and the retention is prefilled. Absent = add mode. */
  editTarget?: RetentionEditTarget | null;
  /** Renders the scope picker in Add mode. A named render port rather than a
   *  direct dependency: scope selection is a shared app concern (organization
   *  / team / project data, not owned by this feature), so the caller supplies
   *  its own picker wired to `value`/`onChange`. */
  scopePicker: (props: {
    value: ScopeAssignment[];
    onChange: (value: ScopeAssignment[]) => void;
  }) => React.ReactNode;
}) {
  const defaultPreset = DEFAULT_RETENTION_PRESET_VALUE;

  const [scopes, setScopes] = useState<ScopeAssignment[]>([]);
  const [preset, setPreset] = useState<string>(defaultPreset);
  const [customAmount, setCustomAmount] = useState<string>("");
  const [customUnit, setCustomUnit] = useState<RetentionUnit>("weeks");
  const [attempted, setAttempted] = useState(false);

  const isEditing = !!editTarget;

  // A stored value the reader can't pick (indefinite for a non-admin) shows as a
  // read-only legacy option, so it is never coerced. Absent from Add mode.
  const legacyDays = legacyRetentionDays({ editTarget, isPlatformAdmin, maxRetentionDays });

  // Menu = [legacy?] + presets + [keep-forever (admin)] + custom. Built by a pure
  // helper (unit-tested) so the gating doesn't depend on rendering.
  const presetCollection = createListCollection({
    items: buildRetentionMenuItems({ isPlatformAdmin, legacyDays, billedLocked, maxRetentionDays }),
  });

  useEffect(() => {
    if (!open) return;
    setAttempted(false);
    if (editTarget) {
      // Edit mode: lock to the policy's scope and prefill its current value.
      setScopes([editTarget.scope]);
      const init = initialRetentionState({
        days: editTarget.retentionDays,
        isPlatformAdmin,
        maxRetentionDays,
      });
      setPreset(init.preset);
      setCustomAmount(init.amount);
      setCustomUnit(init.unit);
      return;
    }
    // Add mode: default to the current project so the picker opens on the
    // user's working scope, mirroring the API-key drawer pattern.
    setScopes(
      available.projects.some((p) => p.id === currentProjectId)
        ? [{ scopeType: "PROJECT", scopeId: currentProjectId }]
        : [],
    );
    setPreset(defaultPreset);
    setCustomAmount("");
    setCustomUnit("weeks");
    // Reinit when drawer opens, edit target changes, or the admin flag settles.
    // Exclude currentProjectId and available.projects to avoid wiping edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editTarget, isPlatformAdmin, maxRetentionDays]);

  const resolvedDays = resolveRetentionDays({ preset, customAmount, customUnit });
  const lengthRules = { billedLocked, maxRetentionDays };
  const daysValid = isRetentionDaysValid({ preset, resolvedDays, ...lengthRules });

  // Create/Save stays clickable; an attempt with a problem shows it and focuses it.
  const scopeRef = useRef<HTMLDivElement>(null);
  const presetRef = useRef<HTMLButtonElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const noScope = scopes.length === 0;
  const daysProblem = daysValid ? null : retentionProblem({ preset, resolvedDays, ...lengthRules });

  const trySave = () => {
    if (isSaving) return;
    if (noScope || !daysValid) {
      setAttempted(true);
      focusFirstProblem({ noScope, preset, refs: { scopeRef, amountRef, presetRef } });
      return;
    }
    onSave({ scopes, retentionDays: resolvedDays });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={isEditing ? "Edit retention policy" : "Add retention policy"}
      size="md"
      footer={{
        // Edit drawers reached from a row overflow menu carry only the primary
        // action; the X cancels (row-actions-overflow-menu.md). Add keeps Cancel.
        cancel: isEditing ? undefined : { onClick: onClose },
        primaryAction: {
          label: isEditing ? "Save changes" : "Create",
          onClick: trySave,
          loading: isSaving,
        },
        busy: isSaving,
      }}
    >
      <VStack gap={5} align="stretch">
        <VStack gap={1.5} align="start" width="full">
          <Text fontWeight="600" fontSize="sm">
            Scope
          </Text>
          {isEditing && editTarget ? (
            // Scope is fixed when editing — changing it would mean deleting
            // this rule and creating another, which is what "Add" is for.
            <ScopeReadout scopeType={editTarget.scope.scopeType} name={editTarget.scopeName} />
          ) : (
            <Box ref={scopeRef} tabIndex={-1} outline="none" width="full">
              {scopePicker({ value: scopes, onChange: setScopes })}
              {attempted && noScope && (
                <Text role="alert" fontSize="xs" color="fg.error" marginTop={1.5}>
                  Pick at least one scope.
                </Text>
              )}
            </Box>
          )}
        </VStack>

        <Field.Root invalid={attempted && daysProblem !== null}>
          <Field.Label>Retention</Field.Label>
          <Select.Root
            collection={presetCollection}
            value={[preset]}
            onValueChange={(details) => {
              const v = details.value[0];
              if (v) setPreset(v);
            }}
          >
            <Select.Trigger ref={presetRef} background="bg">
              <Select.ValueText placeholder="Pick a retention" />
            </Select.Trigger>
            <Select.Content>
              {presetCollection.items.map((item) => (
                <Select.Item key={item.value} item={item}>
                  {item.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          {preset === CUSTOM_PRESET_VALUE && (
            <CustomRetentionField
              amount={customAmount}
              unit={customUnit}
              inputRef={amountRef}
              onAmountChange={setCustomAmount}
              onUnitChange={setCustomUnit}
            />
          )}
          {attempted && daysProblem !== null ? (
            <Field.ErrorText>{daysProblem}</Field.ErrorText>
          ) : (
            <Field.HelperText>
              {retentionHelperText({
                preset,
                customAmount,
                daysValid,
                resolvedDays,
                ...lengthRules,
              })}
            </Field.HelperText>
          )}
        </Field.Root>
      </VStack>
    </Drawer>
  );
}

/** The stored value an edited policy keeps when the plan can no longer offer it. */
function legacyRetentionDays({
  editTarget,
  isPlatformAdmin,
  maxRetentionDays,
}: {
  editTarget: RetentionEditTarget | null | undefined;
  isPlatformAdmin: boolean;
  maxRetentionDays: number;
}): number | null {
  if (!editTarget) return null;
  const { preset } = initialRetentionState({
    days: editTarget.retentionDays,
    isPlatformAdmin,
    maxRetentionDays,
  });
  return preset === LEGACY_PRESET_VALUE ? editTarget.retentionDays : null;
}

/** The day count the controls describe; NaN where they describe none. */
function resolveRetentionDays({
  preset,
  customAmount,
  customUnit,
}: {
  preset: string;
  customAmount: string;
  customUnit: RetentionUnit;
}): number {
  // The legacy option is read-only: it can't be saved, only replaced by
  // picking a real option, so it resolves to no valid value.
  if (preset === LEGACY_PRESET_VALUE) return NaN;
  if (preset !== CUSTOM_PRESET_VALUE) return Number(preset);
  const n = Number(customAmount);
  if (!Number.isInteger(n) || n <= 0) return NaN;
  return n * DAYS_PER_UNIT[customUnit];
}

/** Whether a custom length is in range: whole weeks from one week up to the plan's maximum. */
function isCustomRetentionDays({
  days,
  maxRetentionDays,
}: {
  days: number;
  maxRetentionDays: number;
}): boolean {
  return (
    Number.isInteger(days) &&
    days >= MIN_RETENTION_DAYS &&
    days <= maxRetentionDays &&
    days % RETENTION_WEEK_DAYS === 0
  );
}

/**
 * Indefinite (0) is only reachable via the admin-only preset, and a curated preset is
 * pre-vetted, so neither needs a range check. Only the custom field does.
 */
function isRetentionDaysValid({
  preset,
  resolvedDays,
  billedLocked,
  maxRetentionDays,
}: {
  preset: string;
  resolvedDays: number;
  billedLocked: boolean;
  maxRetentionDays: number;
}): boolean {
  if (preset === LEGACY_PRESET_VALUE) return false;
  if (billedLengthLocked({ resolvedDays, billedLocked })) return false;
  if (resolvedDays === INDEFINITE_RETENTION_DAYS) return true;
  if (preset !== CUSTOM_PRESET_VALUE) return true;
  return isCustomRetentionDays({ days: resolvedDays, maxRetentionDays });
}

/** A length the reader may not save because it adds storage to the bill, preset or custom. */
function billedLengthLocked({
  resolvedDays,
  billedLocked,
}: {
  resolvedDays: number;
  billedLocked: boolean;
}): boolean {
  return (
    billedLocked &&
    retentionLengthBillsStorage({ storageBilled: true, retentionDays: resolvedDays })
  );
}

/** Moves focus to the first control that stopped the save, in visual order. */
function focusFirstProblem({
  noScope,
  preset,
  refs,
}: {
  noScope: boolean;
  preset: string;
  refs: {
    scopeRef: RefObject<HTMLElement | null>;
    amountRef: RefObject<HTMLElement | null>;
    presetRef: RefObject<HTMLElement | null>;
  };
}): void {
  if (noScope) refs.scopeRef.current?.focus();
  else if (preset === CUSTOM_PRESET_VALUE) refs.amountRef.current?.focus();
  else refs.presetRef.current?.focus();
}

const LEGACY_NOTE =
  "This length isn't available on your plan. Pick an option above to change it; leaving it keeps the current value.";
function customRangeNote(maxRetentionDays: number): string {
  return `Must be between ${MIN_RETENTION_DAYS} and ${maxRetentionDays} days on your plan, in whole weeks.`;
}

const BILLED_NOTE = `This length adds storage to your bill, so it ${BILLED_LENGTH_LOCKED_NOTE}.`;

/** What is wrong with the chosen length: the legacy option, a billed length or a custom range. */
function retentionProblem({
  preset,
  resolvedDays,
  billedLocked,
  maxRetentionDays,
}: {
  preset: string;
  resolvedDays: number;
  billedLocked: boolean;
  maxRetentionDays: number;
}): string {
  if (preset === LEGACY_PRESET_VALUE) return LEGACY_NOTE;
  if (billedLengthLocked({ resolvedDays, billedLocked })) return BILLED_NOTE;
  return customRangeNote(maxRetentionDays);
}

/** The custom length: a whole number and its unit. */
function CustomRetentionField({
  amount,
  unit,
  inputRef,
  onAmountChange,
  onUnitChange,
}: {
  amount: string;
  unit: RetentionUnit;
  inputRef: Ref<HTMLInputElement>;
  onAmountChange: (amount: string) => void;
  onUnitChange: (unit: RetentionUnit) => void;
}) {
  return (
    <HStack gap={2} marginTop={2} align="start">
      <Input
        ref={inputRef}
        type="number"
        min={1}
        value={amount}
        onChange={(e) => onAmountChange(e.target.value)}
        width="120px"
        placeholder="e.g. 8"
      />
      <Select.Root
        collection={retentionUnitCollection}
        value={[unit]}
        onValueChange={(details) => {
          const picked = retentionUnitCollection.items.find(
            (item) => item.value === details.value[0],
          );
          if (picked) onUnitChange(picked.value);
        }}
      >
        <Select.Trigger background="bg" width="140px">
          <Select.ValueText />
        </Select.Trigger>
        <Select.Content>
          {retentionUnitCollection.items.map((item) => (
            <Select.Item key={item.value} item={item}>
              {item.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </HStack>
  );
}

/** Read-only display of a locked scope in the edit drawer: the scope's tier
 *  icon, name, and a tier badge, matching the policy table's row layout. */
function retentionHelperText({
  preset,
  customAmount,
  daysValid,
  resolvedDays,
  billedLocked,
  maxRetentionDays,
}: {
  preset: string;
  customAmount: string;
  daysValid: boolean;
  resolvedDays: number;
  billedLocked: boolean;
  maxRetentionDays: number;
}): string {
  if (preset === INDEFINITE_PRESET_VALUE) {
    return "Data will be kept indefinitely (exempt from automatic deletion).";
  }
  if (preset === LEGACY_PRESET_VALUE) return LEGACY_NOTE;
  if (preset === CUSTOM_PRESET_VALUE && customAmount && daysValid) {
    return `Stored as ${resolvedDays} days.`;
  }
  if (preset === CUSTOM_PRESET_VALUE && customAmount && !daysValid) {
    return retentionProblem({ preset, resolvedDays, billedLocked, maxRetentionDays });
  }
  return `Custom values start at ${MIN_RETENTION_DAYS} days (1 week) and round to whole weeks.`;
}

function ScopeReadout({
  scopeType,
  name,
}: {
  scopeType: ScopeAssignment["scopeType"];
  name: string;
}) {
  const Icon = SCOPE_ICON[scopeType];
  return (
    <Card variant="nested" tone="neutral" padding="sm">
      <HStack gap={2} width="full">
        <Icon size={14} />
        <Text>{name}</Text>
        <Badge size="sm" colorPalette="gray">
          {scopeType.toLowerCase()}
        </Badge>
      </HStack>
    </Card>
  );
}
