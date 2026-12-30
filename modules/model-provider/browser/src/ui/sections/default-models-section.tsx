/**
 * Default Models — every policy the caller can see, one row per policy.
 * Contract: specs/model-providers/role-based-default-models.feature,
 *           specs/model-providers/model-default-config-cascade.feature.
 */
import type { WireOf } from "@langwatch/api/web";
import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import {
  Badge,
  Box,
  Button,
  HStack,
  IconButton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SectionTitle } from "@langwatch/design-system/typography";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags, NOT_TARGETED } from "@langwatch/feature-flag-contract";
import {
  canonicalModelId,
  isLangWatchJudgeModelId,
  isOwnDecisionModelId,
  isShutDownModel,
  LANGWATCH_DECISION_MODEL_ID,
  MODEL_ROLES,
  type ModelDefaultConfigSnapshot,
  type ModelDefaultFeature,
  type ModelProviderScopeType,
  type ModelRole,
} from "@langwatch/model-provider-contract";
import {
  Building2,
  Edit,
  Folder,
  MoreVertical,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";

import { modelProviderApi } from "../../behavior/model-provider-api.ts";
import { useHostedDecisionModelAccess } from "../../behavior/use-hosted-decision-model.ts";
import {
  DECISION_MODEL_DISPLAY_NAMES,
  isLangWatchHostedModelId,
  isShownDecisionModel,
} from "../../model/decision-model-options.ts";
import {
  compareConfigsByScopeThenName,
  mostSpecificScope,
  resolveRoleAtScope,
  MODEL_ROLE_LABEL,
  type AnchorScope,
} from "../../model/default-model-cascade.ts";
import { useModelProviderHost } from "../../model/model-provider-host.ts";
import {
  filterRowsByScope,
  isCustomModelInScopes,
  type ScopedCustomModel,
  type ScopeFilterValue,
  type ScopeHierarchy,
} from "../../model/provider-scope-filter.ts";
import { ModelChip } from "../elements/model-chip.tsx";

/** A saved default as the browser holds one: its instants are ISO strings. */
type ConfigRow = WireOf<ModelDefaultConfigSnapshot>;

/** Whether the project cannot run a model a default names at these scopes. */
type UnavailableAtScopes = (input: { model: string; scopes: ConfigRow["scopes"] }) => boolean;

interface DefaultModelsSectionProps {
  /** The page header's filter, which narrows this table and the one above it. */
  filter: ScopeFilterValue;
  /** Provider keys currently enabled and reachable from the active scope set.
   *  Used to flag cells whose `provider/...` prefix isn't in the set as needing
   *  an update. `null` skips the check. */
  enabledProviderKeys: Set<string> | null;
  /** Whether the page already knows the project has zero enabled providers. The
   *  section hides itself entirely when this is true AND there are also zero
   *  configs (fresh accounts). Old accounts that nuked their providers keep
   *  seeing the orphan-config table so they can fix it. */
  noProvidersConfigured: boolean;
  /** Org graph the inclusive scope filter and the cascade walk resolve against. */
  hierarchy: ScopeHierarchy;
  /** Configured custom-model display names, keyed by `<provider>/<modelId>`. */
  displayNames: Record<string, string>;
  /** Models an admin added by hand: offered in their scopes whatever their shutdown date. */
  customModels?: readonly ScopedCustomModel[];
}

export function DefaultModelsSection({
  filter,
  enabledProviderKeys,
  noProvidersConfigured,
  hierarchy,
  displayNames,
  customModels = [],
}: DefaultModelsSectionProps) {
  const isUnavailable: UnavailableAtScopes = ({ model, scopes }) => {
    // A LangWatch hosted model needs no provider key of the org's own, only that it is offered:
    // Judge (preview) on Cloud with its flag on, Instant by the access answer.
    if (isLangWatchHostedModelId(model)) {
      if (!isLangWatchJudgeModelId(model)) return !isHostedOffered;
      // No badge until the flag, or the organisation it is asked of, has answered.
      return !isJudgePreviewOffered && !isJudgeUndecided;
    }
    if (enabledProviderKeys && !enabledProviderKeys.has(model.split("/")[0] ?? "")) return true;
    return (
      isShutDownModel(model) && !isCustomModelInScopes({ model, scopes, customModels, hierarchy })
    );
  };
  const host = useModelProviderHost();
  const { projectId, teamId } = host.scope();

  const dataQuery = modelProviderApi.modelProvider.getDefaultModelsForProject.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId },
  );
  const { isOffered: isHostedOffered, isLoading: accessLoading } = useHostedDecisionModelAccess({
    projectId,
  });

  // LangWatch Judge (preview) is a hosted model too: runs only on Cloud, with its flag on for the
  // organization, which is asked of the organization only as the server's gate asks it.
  const { isSaaS } = useUiDeployment();
  const { enabled: isJudgeFlagOn, isLoading: isJudgeFlagLoading } = useFeatureFlag(
    FrontendFlags.release_langwatch_judge_preview,
    {
      projectId: NOT_TARGETED,
      organizationId: hierarchy.organization?.id ?? NOT_TARGETED,
      enabled: !!projectId && !!hierarchy.organization,
    },
  );
  const isJudgePreviewOffered = isSaaS && isJudgeFlagOn;
  const isJudgeUndecided = isSaaS && (isJudgeFlagLoading || !hierarchy.organization);

  const utils = modelProviderApi.useUtils();
  const deleteMutation = modelProviderApi.modelProvider.deleteDefaultModelsConfig.useMutation();
  const handleDelete = async (config: ConfigRow) => {
    try {
      await deleteMutation.mutateAsync({ id: config.id });
      // Refresh every default-model cache so the surfaces that gate on
      // "is a default configured?" — the prompts page, the evaluation wizard —
      // pick the removal up without a window-focus refetch.
      await utils.modelProvider.invalidate();
      host.succeeded({ title: "Config deleted" });
    } catch (error) {
      host.failed({ error, fallbackTitle: "Couldn't remove the default model" });
    }
  };

  const visibleConfigs = (() => {
    const all = dataQuery.data?.configs ?? [];
    // The row's scopes spell the pair `{ type, id }` rather than
    // `{ scopeType, scopeId }`, so they are renamed on the way into the shared
    // predicate rather than the predicate being taught a second spelling.
    const filtered = filterRowsByScope(
      all.map((config) => ({
        config,
        scopes: config.scopes.map((scope) => ({
          scopeType: scope.type,
          scopeId: scope.id,
        })),
      })),
      filter,
      { hierarchy, currentTeamId: teamId ?? null, currentProjectId: projectId ?? null },
    ).map((entry) => entry.config);
    // Rows read broadest scope first (organization, then team, then project),
    // and by scope name within a tier, so the same order the Model Providers
    // table above and the virtual-key picker use.
    return [...filtered].toSorted(compareConfigsByScopeThenName);
  })();

  if (dataQuery.isLoading || !dataQuery.data) {
    return (
      <VStack gap={3} width="full" align="stretch" data-testid="default-models-section">
        <DefaultModelsHeading />
        <DefaultModelsTableSkeleton />
      </VStack>
    );
  }

  const data = dataQuery.data;

  // Fresh accounts (no providers + no configs) hide the section entirely, unless a LangWatch
  // hosted model (Instant or Judge, preview) is offered: that account has a default to change with
  // no key. It stays hidden while the offer loads, so the empty table never flashes. Orphan
  // configs still show the table (red "Update needed" badges). Hidden via display:none, not an
  // early return, so the query observer stays mounted.
  const isHidden =
    noProvidersConfigured &&
    data.configs.length === 0 &&
    !isJudgePreviewOffered &&
    (accessLoading || !isHostedOffered);

  const openAdd = () => host.openPlatformDrawer({ drawer: "defaultModelOverride" });
  const openEdit = (config: ConfigRow) =>
    host.openPlatformDrawer({
      drawer: "defaultModelOverride",
      params: { editingId: config.id },
    });

  return (
    <VStack
      gap={3}
      width="full"
      align="stretch"
      data-testid="default-models-section"
      display={isHidden ? "none" : "flex"}
    >
      <HStack gap={3} align="center" justify="space-between">
        <DefaultModelsHeading />
        <Button size="sm" variant="outline" data-testid="add-config-button" onClick={openAdd}>
          <HStack gap={1}>
            <Plus size={14} />
            <Text>Add config</Text>
          </HStack>
        </Button>
      </HStack>

      <AllConfigsView
        configs={visibleConfigs}
        allConfigs={data.configs}
        features={data.features}
        hierarchy={hierarchy}
        onEdit={openEdit}
        onDelete={handleDelete}
        onAdd={openAdd}
        isUnavailable={isUnavailable}
        displayNames={displayNames}
        isHostedOffered={isHostedOffered}
      />
    </VStack>
  );
}

function DefaultModelsHeading() {
  return (
    <VStack align="start" gap={1}>
      <SectionTitle>Default models</SectionTitle>
      <Text textStyle="body" color="fg.muted">
        AI features across the platform: prompt creation, evaluations, traces search, topic
        clustering and more.
      </Text>
    </VStack>
  );
}

function AllConfigsView({
  configs,
  allConfigs,
  features,
  hierarchy,
  onEdit,
  onDelete,
  onAdd,
  isUnavailable,
  displayNames,
  isHostedOffered,
}: {
  configs: ConfigRow[];
  /** Full cascade input. `configs` is filter-narrowed for display, but cells
   *  still walk the full set when resolving inherited models so the visible row
   *  reflects what code on that scope would actually see at runtime. */
  allConfigs: readonly ConfigRow[];
  features: readonly ModelDefaultFeature[];
  hierarchy: ScopeHierarchy;
  onEdit: (config: ConfigRow) => void;
  onDelete: (config: ConfigRow) => void;
  onAdd: () => void;
  isUnavailable: UnavailableAtScopes;
  displayNames: Record<string, string>;
  isHostedOffered: boolean;
}) {
  if (configs.length === 0) {
    return (
      <NoDataInfoBlock
        size="inline"
        icon={<SlidersHorizontal size={24} />}
        title="No default models configured"
        description="Define a default model for prompt creation, evaluations, traces search, topic clustering and more."
        primaryAction={
          <Button size="sm" variant="outline" onClick={onAdd} data-testid="empty-state-add-config">
            Select default models
          </Button>
        }
      />
    );
  }
  return (
    <ListTable scroll="x" scrollLabel="Default models by scope">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Scopes</ListTable.ColumnHeader>
          {MODEL_ROLES.map((role) => (
            <ListTable.ColumnHeader key={role}>{MODEL_ROLE_LABEL[role]}</ListTable.ColumnHeader>
          ))}
          <ListTable.ActionHeader />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {configs.map((config) => (
          <ListTable.Row key={config.id} data-testid={`config-row-${config.id}`}>
            <ListTable.Cell>
              <HStack gap={2} flexWrap="wrap">
                {config.scopes.map((scope) => (
                  <ScopeChip
                    key={`${scope.type}:${scope.id}`}
                    type={scope.type}
                    name={scope.name}
                  />
                ))}
              </HStack>
            </ListTable.Cell>
            {MODEL_ROLES.map((role) => (
              <ListTable.Cell
                key={role}
                data-testid={`config-row-${config.id}-cell-${role.toLowerCase()}`}
              >
                <ConfigCell
                  role={role}
                  config={config.config}
                  features={features}
                  configs={allConfigs}
                  anchorScope={mostSpecificScope(config.scopes)}
                  hierarchy={hierarchy}
                  onEdit={() => onEdit(config)}
                  isUnavailable={(model) => isUnavailable({ model, scopes: config.scopes })}
                  displayNames={displayNames}
                  isHostedOffered={isHostedOffered}
                />
              </ListTable.Cell>
            ))}
            <ListTable.ActionCell>
              {/* Matches the model-providers table: a vertical 3-dot menu with
                  Edit + Delete rather than a pencil in the row and a Delete
                  button buried in the drawer footer. */}
              <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    aria-label="Config actions"
                    data-testid={`config-row-${config.id}-actions`}
                  >
                    <MoreVertical size={14} />
                  </IconButton>
                </Menu.Trigger>
                <Menu.Content>
                  <Menu.Item
                    value="edit"
                    onClick={(event) => {
                      event.stopPropagation();
                      onEdit(config);
                    }}
                    data-testid={`config-row-${config.id}-edit`}
                  >
                    <Box display="flex" alignItems="center" gap={2}>
                      <Edit size={14} />
                      Edit config
                    </Box>
                  </Menu.Item>
                  <Menu.Item
                    value="delete"
                    color="red.fg"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(config);
                    }}
                    data-testid={`config-row-${config.id}-delete`}
                  >
                    <Box display="flex" alignItems="center" gap={2}>
                      <Trash2 size={14} />
                      Delete config
                    </Box>
                  </Menu.Item>
                </Menu.Content>
              </Menu.Root>
            </ListTable.ActionCell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

function ConfigCell({
  role,
  config,
  features,
  configs,
  anchorScope,
  hierarchy,
  onEdit,
  isUnavailable,
  displayNames,
  isHostedOffered,
}: {
  role: ModelRole;
  config: Record<string, string>;
  features: readonly ModelDefaultFeature[];
  configs: readonly ConfigRow[];
  anchorScope: AnchorScope | null;
  hierarchy: ScopeHierarchy;
  /** Opens the row's edit drawer. Wired to the hover-revealed pencil next to
   *  each chip so the reader can go from "I want to change this model" to the
   *  drawer without hunting for the 3-dot menu. Edits the whole policy, not
   *  just the cell. */
  onEdit: () => void;
  isUnavailable: (model: string) => boolean;
  displayNames: Record<string, string>;
  /** Whether LangWatch Instant (preview) may be offered; if not, an unset cell reads "Not set". */
  isHostedOffered: boolean;
}) {
  // The table is a "final resolved state" view: every cell renders the
  // cascade-resolved role model for the row's scope, whether the policy on this
  // row pins it or inherits it from a wider tier. If nothing in the cascade
  // carries the role, the cell renders a "Not configured" badge — AI features
  // for this role are disabled at this scope until the reader fixes it.
  const resolvedRole = anchorScope
    ? resolveRoleAtScope({ role, configs, anchor: anchorScope, hierarchy })
    : null;
  const resolvedRoleModel = resolvedRole?.model ?? config[role] ?? null;
  const isBorrowed = !!resolvedRole?.inherited;

  // Feature override rows render only when THIS policy pins a feature key AND
  // its value differs from the role-resolved model. If the role is itself
  // unresolved, any feature override IS the new effective value, so it surfaces
  // regardless.
  const featureOverrides = features
    .filter((feature) => feature.role === role && config[feature.key])
    .filter((feature) => config[feature.key] !== resolvedRoleModel);
  const chipNames = { ...displayNames, ...DECISION_MODEL_DISPLAY_NAMES };

  return (
    <VStack align="start" gap={1}>
      <ChipWithEdit onEdit={onEdit}>
        {role === "INSTANT_EVALS" ? (
          <DecisionModelChip
            model={resolvedRoleModel}
            isInvalid={isUnavailable}
            isHostedOffered={isHostedOffered}
          />
        ) : (
          <RoleModelChip
            model={resolvedRoleModel}
            isBorrowed={isBorrowed}
            isInvalid={isUnavailable}
            displayNames={chipNames}
          />
        )}
      </ChipWithEdit>
      {featureOverrides.map((feature) => (
        <ChipWithEdit key={feature.key} onEdit={onEdit} paddingLeft={4}>
          <Text fontSize="xs" color="fg.muted">
            {feature.displayName}
          </Text>
          <ModelChip
            model={canonicalModelId(config[feature.key]!)}
            size="sm"
            invalid={isUnavailable(config[feature.key]!)}
            displayNames={chipNames}
          />
        </ChipWithEdit>
      ))}
    </VStack>
  );
}

/**
 * The Instant Evals cell: unset, or an id the catalogue dropped, reads as the faded LangWatch
 * Instant (preview) default, never "Not configured" (ADR-182 decision 1). Where it is not offered,
 * unset or pinned to it reads "Not set". Only an own model can need an update: no hosted row.
 */
function DecisionModelChip({
  model,
  isInvalid,
  isHostedOffered,
}: {
  model: string | null;
  isInvalid: (model: string) => boolean;
  isHostedOffered: boolean;
}) {
  const shown =
    isShownDecisionModel(model) && (isHostedOffered || isOwnDecisionModelId(model))
      ? canonicalModelId(model)
      : null;
  if (!shown && !isHostedOffered) {
    return (
      <Badge colorPalette="gray" variant="subtle" data-testid="instant-evals-not-set">
        Not set
      </Badge>
    );
  }
  return (
    <ModelChip
      model={shown ?? LANGWATCH_DECISION_MODEL_ID}
      size="sm"
      inherited={!shown}
      invalid={!!shown && isOwnDecisionModelId(shown) && isInvalid(shown)}
      displayNames={DECISION_MODEL_DISPLAY_NAMES}
    />
  );
}

/**
 * Any other role's cell: its resolved model, faded when borrowed from its fallback role
 * (Langy and Judge read Default), or "Not configured" when the cascade has none.
 */
function RoleModelChip({
  model,
  isBorrowed,
  isInvalid,
  displayNames,
}: {
  model: string | null;
  isBorrowed: boolean;
  isInvalid: (model: string) => boolean;
  displayNames: Record<string, string>;
}) {
  if (!model) {
    return (
      <Badge colorPalette="orange" variant="subtle">
        Not configured
      </Badge>
    );
  }
  return (
    <ModelChip
      model={model}
      size="sm"
      inherited={isBorrowed}
      invalid={isInvalid(model)}
      displayNames={displayNames}
    />
  );
}

/**
 * Hover-revealed pencil next to a model chip. Click jumps straight to the
 * row's edit drawer, since the drawer edits the whole policy — not just
 * the cell — matching the data model of one config as one JSON blob.
 */
function ChipWithEdit({
  children,
  onEdit,
  paddingLeft,
}: {
  children: ReactNode;
  onEdit: () => void;
  paddingLeft?: number;
}) {
  // Reveal a pencil button on cell hover. Chakra v3's `_groupHover` relies on a
  // recipe wiring this does not have, so the rule is expressed as raw CSS that
  // is also more obvious about the intent: hover anywhere on this HStack →
  // make `.chip-edit` visible.
  return (
    <HStack
      gap={2}
      paddingLeft={paddingLeft}
      align="center"
      css={{
        "& .chip-edit": { opacity: 0, transition: "opacity 120ms" },
        "&:hover .chip-edit, &:focus-within .chip-edit": { opacity: 1 },
      }}
    >
      {children}
      <IconButton
        className="chip-edit"
        size="xs"
        variant="ghost"
        aria-label="Edit policy"
        onClick={onEdit}
      >
        <Pencil size={12} />
      </IconButton>
    </HStack>
  );
}

const SCOPE_CHIP_PALETTES: Record<ModelProviderScopeType, string> = {
  ORGANIZATION: "blue",
  TEAM: "purple",
  PROJECT: "gray",
};

const SCOPE_CHIP_ICONS: Record<ModelProviderScopeType, typeof Folder> = {
  ORGANIZATION: Building2,
  TEAM: Users,
  PROJECT: Folder,
};

function ScopeChip({ type, name }: { type: ModelProviderScopeType; name: string }) {
  const palette = SCOPE_CHIP_PALETTES[type] ?? "gray";
  const Icon = SCOPE_CHIP_ICONS[type] ?? Folder;
  return (
    <Badge colorPalette={palette} variant="subtle">
      <HStack gap={1}>
        <Icon size={12} aria-hidden />
        <Text>{name}</Text>
      </HStack>
    </Badge>
  );
}

function DefaultModelsTableSkeleton() {
  return (
    <Box width="full" data-testid="default-models-table-skeleton">
      <ListTable scroll="x" scrollLabel="Default models by scope" loading>
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader>Scopes</ListTable.ColumnHeader>
            {MODEL_ROLES.map((role) => (
              <ListTable.ColumnHeader key={role}>{MODEL_ROLE_LABEL[role]}</ListTable.ColumnHeader>
            ))}
            <ListTable.ActionHeader />
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          <ListTable.LoadingRows rows={3} columns={MODEL_ROLES.length + 2} />
        </ListTable.Body>
      </ListTable>
    </Box>
  );
}
