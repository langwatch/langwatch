/**
 * "Create new secret key": key type, name, scope and expiry up front; the rest under Advanced.
 * Every level offered is bounded by what the caller holds at the selected scope — the
 * mint refuses (`api_key_scope_violation`) rather than dropping one.
 */

import { computePermissionsFromSelections } from "@langwatch/api-key-contract";
import type { ApiKeyRole } from "@langwatch/api-key-contract";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Drawer } from "@langwatch/design-system/drawer";
import {
  Accordion,
  Box,
  createListCollection,
  HStack,
  Input,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { ScopeChipPicker, type ScopeTriadEntry } from "@langwatch/design-system/scope-chip-picker";
import { ScopeNameBadge } from "@langwatch/design-system/scope-name-badge";
import { RawSegmentGroup as SegmentGroup } from "@langwatch/design-system/segmented-control";
import { Select } from "@langwatch/design-system/select";
import { SettingsField } from "@langwatch/design-system/settings-field";
import { SmallLabel } from "@langwatch/design-system/small-label";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

import { apiKeyApi } from "../../behavior/api-key-api.ts";
import { useGrantablePermissions } from "../../behavior/use-grantable-permissions.ts";
import {
  earliestCustomExpiration,
  EXPIRATION_NEVER,
  EXPIRATION_OPTIONS,
  type CreateApiKeyInput,
  isExpirationChosen,
  resolveExpiresAt,
} from "../../model/api-key-form.ts";
import { useApiKeyHost } from "../../model/api-key-host.ts";
import { deriveBindingRole, type PermissionMode } from "../../model/api-key-permissions.ts";
import {
  PermissionCategoryList,
  PermissionCounter,
  type PermissionSelection,
} from "../blocks/permission-category-list.tsx";

type MyBindings = {
  data: { scopeType: string; scopeId: string; role: ApiKeyRole }[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => unknown;
};

type OrgProject = { id: string; name: string; teamId: string };
type OrgTeam = { id: string; name: string };

type CreateKeyForm = {
  name: string;
  description: string;
  expirationPreset: string;
  customDate: string;
  permissionMode: PermissionMode;
  keyType: "personal" | "service";
};

type KeyReader = {
  myBindings: MyBindings["data"];
  organizationId: string;
  orgProjects: OrgProject[];
};

function assignedUserFor({
  isAdmin,
  selectedUserId,
  currentUserId,
}: {
  isAdmin: boolean;
  selectedUserId: string;
  currentUserId: string;
}): string | undefined {
  return isAdmin && selectedUserId && selectedUserId !== currentUserId ? selectedUserId : undefined;
}

function createKeyInput({
  form,
  categorySelections,
  selectedScopes,
  primaryScope,
  assignee,
  reader,
}: {
  form: CreateKeyForm;
  categorySelections: Record<string, PermissionSelection>;
  selectedScopes: ScopeTriadEntry[];
  primaryScope: { scopeType: string; scopeId: string };
  assignee: Parameters<typeof assignedUserFor>[0];
  reader: KeyReader;
}): CreateApiKeyInput {
  const { permissionMode, keyType } = form;
  const isServiceKey = keyType === "service";
  return {
    name: form.name,
    description: form.description,
    expiresAt: resolveExpiresAt({ preset: form.expirationPreset, customDate: form.customDate }),
    permissionMode,
    keyType,
    assignedToUserId: assignedUserFor(assignee),
    scopeType: primaryScope.scopeType,
    scopeId: primaryScope.scopeId,
    permissions:
      permissionMode === "restricted"
        ? computePermissionsFromSelections(categorySelections)
        : undefined,
    bindings: selectedScopes.map((s) => ({
      role: deriveBindingRole({
        permissionMode,
        scopeType: s.scopeType,
        scopeId: s.scopeId,
        ...reader,
        isServiceKey,
      }),
      scopeType: s.scopeType,
      scopeId: s.scopeId,
    })),
  };
}

const ACCESS_NOTE_ID = "api-key-access-note";

type KeyField = "name" | "scope" | "permissions" | "expiration";

/** The fields that sit under Advanced: a gap in one opens it before focus moves there. */
const ADVANCED_FIELDS: readonly KeyField[] = ["permissions"];

const ADVANCED_SECTION = "advanced";

/** The unmet requirements, in the order the form shows them. */
function missingFields(input: {
  name: string;
  expirationChosen: boolean;
  hasAnySelection: boolean;
  hasScope: boolean;
}): KeyField[] {
  const missing: KeyField[] = [];
  if (!input.name.trim()) missing.push("name");
  if (!input.hasScope) missing.push("scope");
  if (!input.expirationChosen) missing.push("expiration");
  if (!input.hasAnySelection) missing.push("permissions");
  return missing;
}

const FIELD_ERROR: Record<Exclude<KeyField, "expiration">, string> = {
  name: "Enter a name for this key.",
  scope: "Choose where this key can be used.",
  permissions: "Choose at least one permission, or switch to All.",
};

function focusKeyField({
  field,
  targets,
  fallback,
}: {
  field: KeyField;
  targets: Record<KeyField, RefObject<HTMLElement | null>>;
  fallback: RefObject<HTMLElement | null>;
}) {
  const target = targets[field].current ?? fallback.current;
  if (field === "name") return target?.focus();
  // A missing expiry means Custom with no date: the date input, not the select trigger.
  const dateInput =
    field === "expiration" ? target?.querySelector<HTMLElement>("input[type='date']") : null;
  if (dateInput) dateInput.focus();
  else focusWithin(target);
}

function accessReason(myBindings: MyBindings): string {
  return myBindings.isError
    ? "Couldn't read your access. Retry above, then create the key."
    : "Reading your access. Create is available once it loads.";
}

function AccessNote({ myBindings }: { myBindings: MyBindings }) {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try {
      await myBindings.refetch();
    } finally {
      setRetrying(false);
    }
  };
  return (
    <Box id={ACCESS_NOTE_ID} width="full">
      {myBindings.isError ? (
        <Banner
          status="error"
          title="Couldn't read your access"
          icon={<TriangleAlert size={16} aria-hidden="true" />}
          action={
            <BannerAction
              onClick={() => void retry()}
              loading={retrying}
              data-testid="api-key-access-retry"
            >
              Retry
            </BannerAction>
          }
        >
          A key can only carry the access you hold, so none can be created until it loads. What you
          have entered is kept.
        </Banner>
      ) : (
        <Text as="output" textStyle="caption" color="fg.muted">
          Reading your access. Create is available once it loads.
        </Text>
      )}
    </Box>
  );
}

function focusWithin(element: HTMLElement | null) {
  element
    ?.querySelector<HTMLElement>(
      "button:not([disabled]), input:not([type='hidden']):not([disabled]), [tabindex]:not([tabindex='-1'])",
    )
    ?.focus();
}

function ExpirationHint({ chosen, attempted }: { chosen: boolean; attempted: boolean }) {
  if (chosen) return null;
  return (
    <Text
      textStyle="caption"
      color={attempted ? "fg.error" : "fg.muted"}
      data-testid="api-key-expiration-hint"
    >
      Pick a date, or select No expiration.
    </Text>
  );
}

/**
 * Said before the key is made: a key made for somebody else is not their own, so while overseer
 * access is off it opens nothing in their personal project (ADR-272).
 */
function MemberKeyNote({ organizationId }: { organizationId: string }) {
  const privacy = apiKeyApi.project.personalPrivacy.useQuery({ organizationId });
  if (!privacy.data?.areAdminsClosedOut) return null;
  return (
    <Text as="output" textStyle="caption" color="fg.muted">
      This key won't open their personal project. They can create one themselves.
    </Text>
  );
}

function KeyTypeField({
  organizationId,
  currentUserId,
  keyType,
  onKeyTypeChange,
  selectedUserId,
  onUserChange,
  memberCollection,
}: {
  organizationId: string;
  currentUserId: string;
  keyType: "personal" | "service";
  onKeyTypeChange: (next: "personal" | "service") => void;
  selectedUserId: string;
  onUserChange: (next: string) => void;
  memberCollection: ReturnType<typeof createListCollection<{ label: string; value: string }>>;
}) {
  return (
    <SettingsField label="Key type">
      <VStack gap={2} align="start" width="full">
        <SegmentGroup.Root
          size="sm"
          value={keyType}
          onValueChange={(e) => onKeyTypeChange(e.value as "personal" | "service")}
        >
          <SegmentGroup.Indicator />
          <SegmentGroup.Item value="personal">
            <SegmentGroup.ItemText>Personal</SegmentGroup.ItemText>
            <SegmentGroup.ItemHiddenInput />
          </SegmentGroup.Item>
          <SegmentGroup.Item value="service">
            <SegmentGroup.ItemText>Service</SegmentGroup.ItemText>
            <SegmentGroup.ItemHiddenInput />
          </SegmentGroup.Item>
        </SegmentGroup.Root>
        {keyType === "personal" && (
          <VStack gap={2} align="start" width="full">
            <Text textStyle="caption" color="fg.muted">
              Tied to a user. If the user is removed from the organization, this key will be
              disabled.
            </Text>
            <Select.Root
              collection={memberCollection}
              value={selectedUserId ? [selectedUserId] : []}
              onValueChange={(details) => {
                const val = details.value[0] ?? "";
                onUserChange(val);
              }}
            >
              <Select.Trigger width="full">
                <Select.ValueText placeholder="Select user" />
              </Select.Trigger>
              <Select.Content>
                {memberCollection.items.map((item) => (
                  <Select.Item key={item.value} item={item}>
                    {item.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            {selectedUserId && selectedUserId !== currentUserId && (
              <MemberKeyNote organizationId={organizationId} />
            )}
          </VStack>
        )}
        {keyType === "service" && (
          <Text textStyle="caption" color="fg.muted">
            Not tied to any user. Cannot be revoked when a user leaves. Set permissions below.
          </Text>
        )}
      </VStack>
    </SettingsField>
  );
}

function PermissionsField({
  error,
  permissionMode,
  onModeChange,
  selections,
  userPermissions,
  onSelectionsChange,
  containerRef,
  listRef,
}: {
  error: string | undefined;
  permissionMode: "all" | "restricted";
  onModeChange: (next: "all" | "restricted") => void;
  selections: Record<string, PermissionSelection>;
  userPermissions: string[];
  onSelectionsChange: (next: Record<string, PermissionSelection>) => void;
  containerRef: RefObject<HTMLDivElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <SettingsField label="Permissions" error={error}>
      <VStack ref={containerRef} gap={2} align="start" width="full">
        <HStack justify="space-between" width="full">
          <SegmentGroup.Root
            size="sm"
            value={permissionMode}
            onValueChange={(e) => onModeChange(e.value as "all" | "restricted")}
          >
            <SegmentGroup.Indicator />
            <SegmentGroup.Item value="all">
              <SegmentGroup.ItemText>All</SegmentGroup.ItemText>
              <SegmentGroup.ItemHiddenInput />
            </SegmentGroup.Item>
            <SegmentGroup.Item value="restricted">
              <SegmentGroup.ItemText>Restricted</SegmentGroup.ItemText>
              <SegmentGroup.ItemHiddenInput />
            </SegmentGroup.Item>
          </SegmentGroup.Root>
          {permissionMode === "restricted" && (
            <PermissionCounter
              count={Object.values(selections).filter((v) => v && v !== "none").length}
            />
          )}
        </HStack>

        {permissionMode === "all" && (
          <Text textStyle="caption" color="fg.muted">
            Full access within the selected scope, bounded by your role.
          </Text>
        )}

        {permissionMode === "restricted" && (
          <Box ref={listRef} width="full">
            <PermissionCategoryList
              selections={selections}
              userPermissions={userPermissions}
              onChange={onSelectionsChange}
            />
          </Box>
        )}
      </VStack>
    </SettingsField>
  );
}

function scopeName({
  scope,
  orgProjects,
  orgTeams,
  organizationName,
}: {
  scope: ScopeTriadEntry;
  orgProjects: OrgProject[];
  orgTeams: OrgTeam[];
  organizationName: string | undefined;
}): string | undefined {
  if (scope.scopeType === "PROJECT") return orgProjects.find((p) => p.id === scope.scopeId)?.name;
  if (scope.scopeType === "TEAM") return orgTeams.find((t) => t.id === scope.scopeId)?.name;
  return organizationName;
}

/**
 * Moves focus to a field with a gap, a frame after the request: Advanced unhides its content in
 * its own render, and a hidden field cannot take focus. A fresh request object per submit lets a
 * second submit with the same gap refocus it.
 */
function useGapFocus() {
  const [request, setRequest] = useState<{ field: KeyField } | null>(null);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    scope: useRef<HTMLDivElement>(null),
    permissions: useRef<HTMLDivElement>(null),
    expiration: useRef<HTMLDivElement>(null),
    permissionsField: useRef<HTMLDivElement>(null),
  };
  useEffect(() => {
    if (!request) return;
    const frame = requestAnimationFrame(() =>
      focusKeyField({ field: request.field, targets: refs, fallback: refs.permissionsField }),
    );
    return () => cancelAnimationFrame(frame);
    // The refs are stable; only a new request moves focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  return {
    refs,
    request: (field: KeyField) => setRequest({ field }),
    clear: () => setRequest(null),
  };
}

/** What the key will carry, in one line so a closed Advanced hides nothing; the name is a badge. */
function keySummary({
  keyType,
  permissionMode,
  selectedScopes,
  orgProjects,
  orgTeams,
  organizationName,
}: {
  keyType: "personal" | "service";
  permissionMode: PermissionMode;
  selectedScopes: ScopeTriadEntry[];
  orgProjects: OrgProject[];
  orgTeams: OrgTeam[];
  organizationName: string | undefined;
}): ReactNode {
  const kind = keyType === "service" ? "Service key" : "Personal key";
  const access = permissionMode === "all" ? "all permissions" : "restricted permissions";
  const [only] = selectedScopes;
  if (!only) return `${kind} with ${access}, no scope chosen yet.`;
  if (selectedScopes.length > 1)
    return `${kind} with ${access} on ${selectedScopes.length} scopes.`;
  const named = scopeName({ scope: only, orgProjects, orgTeams, organizationName });
  return (
    <>
      {kind} with {access} on {named ? <ScopeNameBadge name={named} /> : "the selected scope"}.
    </>
  );
}

function AdvancedSection({
  open,
  onOpenChange,
  summary,
  children,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  summary: ReactNode;
  children: ReactNode;
}) {
  return (
    <Accordion.Root
      collapsible
      width="full"
      value={open ? [ADVANCED_SECTION] : []}
      onValueChange={(details) => onOpenChange(details.value.includes(ADVANCED_SECTION))}
    >
      <Accordion.Item value={ADVANCED_SECTION} width="full">
        <Accordion.ItemTrigger paddingY={2} data-testid="api-key-advanced-toggle">
          <HStack width="full" justify="space-between">
            <VStack gap={0} align="start">
              <SmallLabel>Advanced</SmallLabel>
              <Text textStyle="caption" color="fg.muted" data-testid="api-key-advanced-summary">
                {summary}
              </Text>
            </VStack>
            <Accordion.ItemIndicator>
              <ChevronDown size={16} aria-hidden="true" />
            </Accordion.ItemIndicator>
          </HStack>
        </Accordion.ItemTrigger>
        <Accordion.ItemContent>
          <VStack gap={5} align="start" width="full" paddingTop={2}>
            {children}
          </VStack>
        </Accordion.ItemContent>
      </Accordion.Item>
    </Accordion.Root>
  );
}

/**
 * The ceiling the mint checks (every selected scope, for the key's owner), and the reader's
 * access as one load: the form is judged only once both the bindings and the ceiling land.
 */
function useKeyCeiling({
  organizationId,
  selectedScopes,
  primaryScope,
  owner,
  isServiceKey,
  enabled,
  myBindings,
}: {
  organizationId: string;
  selectedScopes: ScopeTriadEntry[];
  primaryScope: ScopeTriadEntry;
  owner: { isAdmin: boolean; selectedUserId: string; currentUserId: string };
  isServiceKey: boolean;
  enabled: boolean;
  myBindings: MyBindings;
}): { userPermissions: string[]; access: MyBindings } {
  const assignsOther =
    owner.isAdmin && !!owner.selectedUserId && owner.selectedUserId !== owner.currentUserId;
  const grantable = useGrantablePermissions({
    organizationId,
    scopes: selectedScopes.length > 0 ? selectedScopes : [primaryScope],
    ownerUserId: assignsOther ? owner.selectedUserId : void 0,
    isServiceKey,
    enabled,
  });
  return {
    userPermissions: grantable.permissions,
    access: {
      data: myBindings.data,
      isLoading: myBindings.isLoading || grantable.isLoading,
      isError: myBindings.isError || grantable.isError,
      refetch: () => Promise.all([myBindings.refetch(), grantable.refetch()]),
    },
  };
}

export function CreateApiKeyDrawer({
  isOpen,
  isCreating,
  myBindings,
  orgProjects,
  orgTeams,
  organizationId,
  organizationName,
  currentTeamId,
  currentProjectId,
  prefill,
  notice,
  onClose,
  onCreate,
}: {
  isOpen: boolean;
  isCreating: boolean;
  myBindings: MyBindings;
  orgProjects: OrgProject[];
  orgTeams: OrgTeam[];
  organizationId: string;
  organizationName: string | undefined;
  currentTeamId?: string;
  currentProjectId?: string;
  /** The key the form opens filled with, such as a legacy key's replacement; no expiry. */
  prefill?: Pick<CreateApiKeyInput, "name" | "description" | "scopeId" | "keyType">;
  /** A warning over the form, such as that the key being replaced already stopped working. */
  notice?: ReactNode;
  onClose: () => void;
  onCreate: (input: CreateApiKeyInput) => void;
}) {
  const host = useApiKeyHost();
  const currentUserId = host.currentUser()?.id ?? "";

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [expirationPreset, setExpirationPreset] = useState(EXPIRATION_NEVER);
  const [customDate, setCustomDate] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<ScopeTriadEntry[]>([]);
  const [permissionMode, setPermissionMode] = useState<"all" | "restricted">("all");
  const [categorySelections, setCategorySelections] = useState<Record<string, PermissionSelection>>(
    {},
  );
  const [keyType, setKeyType] = useState<"personal" | "service">("personal");
  const [selectedUserId, setSelectedUserId] = useState("");

  const orgMembers = apiKeyApi.apiKey.orgMembers.useQuery({ organizationId }, { enabled: isOpen });
  const isAdmin = (orgMembers.data?.length ?? 0) > 0;

  // Recomputed on every open rather than once, so a drawer opened just after
  // midnight cannot offer yesterday as the earliest custom expiry.
  const minCustomDate = earliestCustomExpiration();

  const expirationCollection = createListCollection({ items: EXPIRATION_OPTIONS });

  const memberCollection = createListCollection({
    items: (orgMembers.data ?? []).map((m) => ({
      label: m.name ?? m.email ?? m.id,
      value: m.id,
    })),
  });

  const primaryScope = selectedScopes[0] ?? {
    scopeType: "PROJECT" as const,
    scopeId: currentProjectId ?? "",
  };

  const { userPermissions, access } = useKeyCeiling({
    organizationId,
    selectedScopes,
    primaryScope,
    owner: { isAdmin, selectedUserId, currentUserId },
    isServiceKey: keyType === "service",
    enabled: isOpen,
    myBindings,
  });

  const [attempted, setAttempted] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const gapFocus = useGapFocus();

  const resetForm = () => {
    setAttempted(false);
    setAdvancedOpen(false);
    gapFocus.clear();
    setName(prefill?.name ?? "");
    setDescription(prefill?.description ?? "");
    setExpirationPreset(EXPIRATION_NEVER);
    setCustomDate("");
    const scopeId = prefill?.scopeId ?? currentProjectId;
    setSelectedScopes(scopeId ? [{ scopeType: "PROJECT", scopeId }] : []);
    setPermissionMode("all");
    setCategorySelections({});
    setKeyType(prefill?.keyType ?? "personal");
    setSelectedUserId(currentUserId);
  };

  useEffect(() => {
    if (isOpen) resetForm();
    // The form is reset when the drawer opens and when the reader changes, and
    // deliberately not when anything the reset writes changes — listing those
    // would re-run the reset over the reader's own edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, currentUserId]);

  const handleCreate = () => {
    if (isCreating) return;
    const [firstMissing] = missing;
    if (firstMissing) {
      setAttempted(true);
      if (missing.some((field) => ADVANCED_FIELDS.includes(field))) setAdvancedOpen(true);
      gapFocus.request(firstMissing);
      return;
    }
    onCreate(
      createKeyInput({
        form: { name, description, expirationPreset, customDate, permissionMode, keyType },
        categorySelections,
        selectedScopes,
        primaryScope,
        assignee: { isAdmin, selectedUserId, currentUserId },
        reader: { myBindings: myBindings.data, organizationId, orgProjects },
      }),
    );
  };

  const hasAnySelection =
    permissionMode === "all" || Object.values(categorySelections).some((v) => v !== "none");

  const expirationChosen = isExpirationChosen({ preset: expirationPreset, customDate });

  const missing = missingFields({
    name,
    expirationChosen,
    hasAnySelection,
    hasScope: selectedScopes.length > 0,
  });
  const showError = (field: Exclude<KeyField, "expiration">) =>
    attempted && missing.includes(field) ? FIELD_ERROR[field] : undefined;
  const accessBlocked = access.isLoading || access.isError;

  return (
    <Drawer
      size="lg"
      open={isOpen}
      onClose={() => {
        onClose();
        resetForm();
      }}
      title="Create new secret key"
      footer={{
        cancel: { onClick: onClose },
        busy: isCreating,
        primaryAction: {
          label: "Create secret key",
          onClick: handleCreate,
          loading: isCreating,
          disabledReason: accessBlocked ? accessReason(access) : void 0,
          "data-testid": "api-key-create-submit",
        },
      }}
    >
      <VStack gap={5} align="start">
        {accessBlocked && <AccessNote myBindings={access} />}
        {notice}
        {/* Key type — only admins can create service keys */}
        {isAdmin && (
          <KeyTypeField
            organizationId={organizationId}
            currentUserId={currentUserId}
            keyType={keyType}
            onKeyTypeChange={setKeyType}
            selectedUserId={selectedUserId}
            onUserChange={setSelectedUserId}
            memberCollection={memberCollection}
          />
        )}

        <SettingsField label="Name" error={showError("name")}>
          <Input
            ref={gapFocus.refs.name}
            placeholder="e.g., CI Pipeline, Local Dev"
            data-testid="api-key-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </SettingsField>

        <SettingsField label="Scope" error={showError("scope")}>
          <Box ref={gapFocus.refs.scope} width="full">
            <ScopeChipPicker
              value={selectedScopes}
              onChange={(next) => {
                setSelectedScopes(next);
                setCategorySelections({});
              }}
              organizationId={organizationId}
              organizationName={organizationName}
              availableTeams={orgTeams}
              availableProjects={orgProjects}
              label=""
              showQuickPicks
              currentOrganizationId={organizationId}
              currentTeamId={currentTeamId}
              currentProjectId={currentProjectId}
            />
          </Box>
        </SettingsField>

        <SettingsField label="Expiration">
          <VStack ref={gapFocus.refs.expiration} gap={1} align="start" width="full">
            <Select.Root
              collection={expirationCollection}
              value={[expirationPreset]}
              onValueChange={(details) => {
                const val = details.value[0] ?? EXPIRATION_NEVER;
                setExpirationPreset(val);
                if (val !== "custom") setCustomDate("");
              }}
            >
              <Select.Trigger width="full" data-testid="api-key-expiration">
                <Select.ValueText placeholder="Choose when this key expires" />
              </Select.Trigger>
              <Select.Content width="300px" paddingY={2}>
                {EXPIRATION_OPTIONS.map((option) => (
                  <Select.Item key={option.value} item={option}>
                    {option.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            {expirationPreset === "custom" && (
              <Input
                type="date"
                aria-label="Expiry date"
                value={customDate}
                min={minCustomDate}
                onChange={(e) => setCustomDate(e.target.value)}
              />
            )}
            <ExpirationHint chosen={expirationChosen} attempted={attempted} />
          </VStack>
        </SettingsField>

        <AdvancedSection
          open={advancedOpen}
          onOpenChange={setAdvancedOpen}
          summary={keySummary({
            keyType,
            permissionMode,
            selectedScopes,
            orgProjects,
            orgTeams,
            organizationName,
          })}
        >
          <SettingsField label="Description (optional)">
            <Textarea
              placeholder="What is this key used for?"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={3}
              resize="vertical"
            />
          </SettingsField>

          <PermissionsField
            error={showError("permissions")}
            permissionMode={permissionMode}
            onModeChange={(mode) => {
              setPermissionMode(mode);
              if (mode === "all") setCategorySelections({});
            }}
            selections={categorySelections}
            userPermissions={userPermissions}
            onSelectionsChange={setCategorySelections}
            containerRef={gapFocus.refs.permissionsField}
            listRef={gapFocus.refs.permissions}
          />
        </AdvancedSection>
      </VStack>
    </Drawer>
  );
}
