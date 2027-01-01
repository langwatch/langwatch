import { Link } from "@langwatch/browser-host/link";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { InputGroup } from "@langwatch/design-system/input-group";
import { NoModelsConfiguredCallout } from "@langwatch/design-system/no-models-configured-callout";
import {
  Box,
  Button,
  createListCollection,
  Field,
  Flex,
  HStack,
  Input,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { isProviderKey, ProviderIconGlyph } from "@langwatch/design-system/provider-icons";
import { scrollToListItem, Select } from "@langwatch/design-system/select";
import { titleCase } from "@langwatch/design-system/string-casing";
import { Tooltip } from "@langwatch/design-system/tooltip";
import {
  BUILT_IN_MODELS_GROUP_KEY,
  type BuiltInModel,
  canonicalModelId,
  type GroupedModelOptions,
  findSelectedOptions,
  isServedOnlyAsBuiltIn,
  isShutDownModel,
  modelShutdownNoticeOf,
  modelSelectionFrom,
  type ModelOption,
  unavailableModelMark,
  unavailableModelReason,
} from "@langwatch/model-provider-contract";
import {
  MODEL_ICON_SIZE,
  MODEL_ICON_SIZE_SM,
} from "@langwatch/prompt-contract/llm-config-constants";
import { AlertTriangle, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { LuSettings2 } from "react-icons/lu";

import { api } from "../../behavior/model-provider-api.ts";
import { ModelShutdownMark, ModelShutdownSentence } from "./model-shutdown-mark.tsx";

export const useModelSelectionOptions = ({
  options,
  model,
  mode = "chat",
  featureKey,
  builtInModels,
}: {
  options: string[];
  model: string;
  mode?: "chat" | "embedding";
  featureKey?: string | undefined;
  /** Models LangWatch serves itself, listed first and needing no provider. */
  builtInModels?: readonly BuiltInModel[] | undefined;
}) => {
  const { project } = useOrganizationTeamProject();
  // `listAllForProjectForFrontend` returns only providers actually stored
  // against a scope reachable from this project, unlike the legacy
  // env-fed-defaults merge that leaked unrelated providers into the picker.
  const modelProviders = api.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: !!project?.id },
  );

  const { selectOptions, groupedByProvider } = modelSelectionFrom({
    providers: modelProviders.data ?? [],
    options,
    mode,
    featureKey,
    ...(builtInModels ? { builtInModels } : {}),
  });

  const [modelOption] = findSelectedOptions({ options: selectOptions, model });

  // THE LOCAL DEV ESCAPE HATCH DID NOT TRAVEL. It read `import.meta.env.PROD`,
  // and a reusable package may not read the environment (ADR-101) — the same
  // refusal `@langwatch/prompt-browser`'s own model selector records. What is lost
  // is `?__no_models=1` making the empty state visually testable in a dev
  // build; the empty state itself is unchanged.
  const forceEmpty = false;

  return {
    modelOption,
    selectOptions,
    groupedByProvider,
    /** True while the providers query is in flight. Callers that
     *  render their own trigger should show a skeleton instead of the
     *  empty-state callout so the user doesn't see a "No models
     *  configured" flash before the data resolves. */
    isLoading: modelProviders.isLoading,
    /** False while the providers are unread, or their read failed or has no project to ask for:
     *  a custom model cannot be told from the provider's own then. */
    areProvidersRead: modelProviders.data !== undefined,
    /** True when the project has zero models of the requested mode
     *  available. Lets callers that render their own trigger (e.g.
     *  LLMConfigField) swap to the empty-state callout instead of
     *  echoing back the stale persisted value. */
    isEmpty: selectOptions.length === 0 || forceEmpty,
  };
};

type SelectorSize = "sm" | "md" | "full";

/** A model that cannot run reads as a refusal; an unknown model only as unresolved. */
function selectedModelColor({
  isUnavailable,
  isUnknown,
}: {
  isUnavailable: boolean;
  isUnknown: boolean;
}): string | undefined {
  if (isUnavailable) return "red.fg";
  if (isUnknown) return "fg.subtle";

  return undefined;
}

const SKELETON_WIDTHS: Record<SelectorSize, string> = {
  full: "full",
  sm: "180px",
  md: "240px",
};

const SKELETON_HEIGHTS: Record<SelectorSize, string> = {
  full: "40px",
  sm: "28px",
  md: "40px",
};

const TRIGGER_WIDTHS: Record<SelectorSize, string> = {
  full: "100%",
  sm: "auto",
  md: "auto",
};

/** Chakra's Select has no "full" size; the width carries that instead. */
const SELECT_SIZES: Record<SelectorSize, "sm" | "md" | undefined> = {
  full: undefined,
  sm: "sm",
  md: "md",
};

/** Case-insensitive match on either the label or the model id, groups dropped when empty. */
function filterGroupsBySearch(groups: GroupedModelOptions, search: string): GroupedModelOptions {
  const needle = search.toLowerCase();

  return groups
    .map((group) => ({
      ...group,
      models: group.models.filter(
        (item) =>
          item.label.toLowerCase().includes(needle) || item.value.toLowerCase().includes(needle),
      ),
    }))
    .filter((group) => group.models.length > 0);
}

/** After a search, the highlight follows the first surviving row. */
function highlightAfterSearch({
  current,
  items,
}: {
  current: string | null;
  items: ModelOption[];
}): { changed: boolean; value: string | null } {
  const stillListed = items.some((item) => item.value === current);
  if (stillListed) return { changed: false, value: current };

  const firstValue = items[0]?.value ?? null;

  return { changed: firstValue !== current, value: firstValue };
}

function UnavailableMark({ mark, size }: { mark: string; size: SelectorSize }) {
  const isSmall = size === "sm";

  return (
    <HStack gap={1} color="red.fg" flexShrink={0}>
      <AlertTriangle size={isSmall ? 12 : 14} aria-hidden />
      <Text
        textStyle={isSmall ? "micro" : "caption"}
        fontWeight="medium"
        textTransform="uppercase"
        letterSpacing="wide"
      >
        {mark}
      </Text>
    </HStack>
  );
}

/**
 * Provider gone (deleted, or never configured at any reachable scope), or the
 * model shut down: the value is still persisted on the form, but it has to change
 * before the feature can run. Same chip treatment ModelChip renders in the table.
 */
function SelectedModelValue({
  isUnavailable,
  isUnknown,
  hasShutdownMark,
  label,
  model,
  providerKey,
  size,
  detail,
  nameFont = "mono",
}: {
  isUnavailable: boolean;
  isUnknown: boolean;
  /** Whether the trigger marks a coming shutdown itself, having no line below to say it. */
  hasShutdownMark: boolean;
  label: string;
  model: string;
  providerKey: string;
  size: SelectorSize;
  detail?: string | undefined;
  nameFont?: "mono" | "body" | undefined;
}) {
  const isSmall = size === "sm";
  const nameStyle = { mono: isSmall ? "monoSm" : "mono", body: isSmall ? "xs" : "sm" }[nameFont];

  return (
    <HStack overflow="hidden" gap={2} align="center">
      {isProviderKey(providerKey) && (
        <ProviderIconGlyph
          provider={providerKey}
          size={isSmall ? MODEL_ICON_SIZE_SM : MODEL_ICON_SIZE}
        />
      )}
      {/* A detail the name leaves no room for drops to a second line, which is not shown. */}
      <Flex
        height="1lh"
        minWidth="3ch"
        wrap="wrap"
        align="center"
        alignContent="flex-start"
        columnGap={2}
        rowGap={4}
        overflow="hidden"
      >
        <Box
          data-testid="model-selector-name"
          data-name-font={nameFont}
          textStyle={nameStyle}
          lineHeight="inherit"
          lineClamp={1}
          wordBreak="break-all"
          color={selectedModelColor({ isUnavailable, isUnknown })}
          textDecoration={isUnavailable ? "line-through" : undefined}
        >
          {label}
        </Box>
        {detail && (
          <Box
            as="span"
            data-testid="model-selector-detail"
            textStyle="xs"
            color="fg.subtle"
            lineHeight="inherit"
            whiteSpace="nowrap"
          >
            {detail}
          </Box>
        )}
      </Flex>
      {isUnavailable && (
        <Tooltip
          content={unavailableModelReason({ model })}
          positioning={{ placement: "top" }}
          showArrow
        >
          <UnavailableMark mark={unavailableModelMark({ model })} size={size} />
        </Tooltip>
      )}
      {hasShutdownMark && <ModelShutdownMark model={model} />}
    </HStack>
  );
}

function ModelOptionItem({
  item,
  showDivider,
  size,
}: {
  item: ModelOption;
  showDivider: boolean;
  size: SelectorSize;
}) {
  const isSmall = size === "sm";
  const provider = item.value.split("/")[0] ?? "";
  const shutdown = item.isCustom
    ? { isDue: false as const }
    : modelShutdownNoticeOf({ modelId: item.value });

  return (
    <>
      {showDivider && <Box borderBottom="1px solid" borderColor="border" marginX={2} marginY={1} />}
      <Select.Item item={item} flexShrink={0}>
        <HStack gap={2} minWidth={0}>
          {isProviderKey(provider) && (
            <ProviderIconGlyph provider={provider} size={MODEL_ICON_SIZE} />
          )}
          {item.subtitle ? (
            // A named entry, such as a decision model: its title, then what it is, in full.
            <Box minWidth={0}>
              <Text textStyle={isSmall ? "caption" : "body"} fontWeight="medium" truncate>
                {item.label}
              </Text>
              <Text textStyle="caption" color="fg.muted" data-testid="model-option-subtitle">
                {item.subtitle}
              </Text>
            </Box>
          ) : (
            <Box textStyle={isSmall ? "monoSm" : "mono"} paddingY={isSmall ? 0 : "2px"}>
              {item.label}
              {shutdown.isDue && (
                <Text
                  textStyle="caption"
                  fontFamily="body"
                  color="orange.fg"
                  data-testid="model-option-shutdown"
                >
                  {shutdown.mark}
                </Text>
              )}
            </Box>
          )}
        </HStack>
      </Select.Item>
    </>
  );
}

/** A subtle divider marks where a group's custom models end and the registry's begin. */
function ModelOptionGroup({
  group,
  size,
}: {
  group: GroupedModelOptions[number];
  size: SelectorSize;
}) {
  const hasCustom = group.models.some((m) => m.isCustom);
  const hasRegistry = group.models.some((m) => !m.isCustom);
  const isMixed = hasCustom && hasRegistry;

  return (
    <Select.ItemGroup
      label={
        <HStack gap={2} paddingX={2}>
          <Text fontWeight="medium">{group.label ?? titleCase(group.provider)}</Text>
        </HStack>
      }
    >
      {group.models.map((item, itemIndex) => (
        <ModelOptionItem
          key={item.value}
          item={item}
          showDivider={Boolean(isMixed && !item.isCustom && group.models[itemIndex - 1]?.isCustom)}
          size={size}
        />
      ))}
    </Select.ItemGroup>
  );
}

function ConfigureModelsAction({ size }: { size: SelectorSize }) {
  return (
    <Box flexShrink={0} bg="bg.panel" borderTop="1px solid" borderColor="border" zIndex="1">
      <Button
        width="full"
        fontWeight="500"
        color="fg.muted"
        paddingY={5}
        justifyContent="flex-start"
        variant="ghost"
        colorPalette="gray"
        size="sm"
        borderRadius="none"
        asChild
      >
        <Link
          href="/settings/model-providers"
          isExternal
          _hover={{ textDecoration: "none" }}
          onClick={(e) => e.stopPropagation()}
        >
          <LuSettings2 />
          <Text textStyle={size === "sm" ? "caption" : "body"}>Configure available models</Text>
        </Link>
      </Button>
    </Box>
  );
}

export function ModelSelector({
  model: storedModel,
  options,
  onChange,
  size = "md",
  mode,
  showConfigureAction = false,
  forFeatureLabel,
  open,
  onOpenChange,
  builtInModels,
  builtInModelsHeading,
  detail,
  nameFont,
}: {
  model: string;
  options: string[];
  onChange: (model: string) => void;
  size?: "sm" | "md" | "full";
  mode?: "chat" | "embedding";
  /** When true, shows a "Configure available models" link at the bottom of the dropdown */
  showConfigureAction?: boolean;
  /** Surface-specific label used in the empty-state callout when no
   *  models are available — e.g. "for AI search", "for evaluators".
   *  Optional; the callout falls back to a generic message. */
  forFeatureLabel?: string;
  /** Controlled open state. Pass with onOpenChange to drive the dropdown
   *  from outside — e.g. force-close it when the parent collapses. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Models LangWatch serves itself, listed first even with no provider configured. */
  builtInModels?: readonly BuiltInModel[];
  /** The heading above the built-in models, where "Decision models" does not describe them. */
  builtInModelsHeading?: string;
  /** Quiet text after the chosen model's name, such as what it costs on this surface. */
  detail?: string;
  /** The chosen model's name in the body font rather than the code font. */
  nameFont?: "mono" | "body";
}) {
  const { groupedByProvider, isEmpty, isLoading, modelOption } = useModelSelectionOptions({
    options,
    model: storedModel,
    mode,
    builtInModels,
  });
  const selectedItem = modelOption;
  // The select holds the option's own id, so a legacy stored id still shows as picked.
  const model = selectedItem?.value ?? canonicalModelId(storedModel);

  // ALL hooks must run unconditionally — keep the empty-state early
  // return *after* every hook below so we don't violate React's rules
  // of hooks when isEmpty flips between renders.
  const [modelSearch, setModelSearch] = useState("");

  const groups = groupedByProvider.map((group) =>
    builtInModelsHeading && group.provider === BUILT_IN_MODELS_GROUP_KEY
      ? { ...group, label: builtInModelsHeading }
      : group,
  );
  const filteredGroups = filterGroupsBySearch(groups, modelSearch);

  // Flatten for collection (needed by Chakra Select)
  const allFilteredModels = filteredGroups.flatMap((group) => group.models);

  const modelCollection = createListCollection({
    items: allFilteredModels,
  });

  // Model might not be in the list if it's a custom model or unknown
  const isUnknown = !selectedItem;

  // Provider gone (deleted, or never configured at any reachable scope): the value is still
  // persisted on the form but has to change before the evaluation can run. A built-in model is
  // LangWatch's own offer, so no provider row has to carry it; a decision model the picker no
  // longer offers, or a model its provider shut down, asks for a change even though the
  // provider's group is there.
  const providerKey = model.split("/")[0] ?? "";
  const isUnavailable =
    !!model &&
    !!providerKey &&
    !selectedItem?.isBuiltIn &&
    (isServedOnlyAsBuiltIn(model) ||
      (isUnknown && isShutDownModel(model)) ||
      !groupedByProvider.some((group) => group.provider === providerKey));

  // A custom model runs on its owner's endpoint, whatever day the provider names.
  const saysShutdown =
    !isUnavailable && !selectedItem?.isCustom && modelShutdownNoticeOf({ modelId: model }).isDue;

  const selectValueText = (
    <SelectedModelValue
      isUnavailable={isUnavailable}
      isUnknown={isUnknown}
      hasShutdownMark={saysShutdown && size === "sm"}
      label={selectedItem?.label ?? model}
      model={model}
      providerKey={providerKey}
      size={size}
      detail={detail}
      nameFont={nameFont}
    />
  );

  const [highlightedValue, setHighlightedValue] = useState<string | null>(model);

  useEffect(() => {
    const next = highlightAfterSearch({ current: highlightedValue, items: allFilteredModels });
    if (next.changed) setHighlightedValue(next.value);
  }, [modelSearch, highlightedValue, allFilteredModels]);

  // Skeleton while the providers query is in flight so the empty
  // state doesn't flash before the data resolves.
  if (isLoading) {
    return (
      <Skeleton width={SKELETON_WIDTHS[size]} height={SKELETON_HEIGHTS[size]} borderRadius="md" />
    );
  }

  // Honest empty state: when the project has zero enabled providers
  // (or zero models of the requested mode), render a guided callout
  // instead of the dropdown. The prior behaviour was to render the
  // System fallback string ("openai/gpt-5.2") in gray, which looked
  // like a real selection but errored at runtime.
  if (isEmpty) {
    return <NoModelsConfiguredCallout size={size} forFeatureLabel={forFeatureLabel} />;
  }

  const select = (
    <Select.Root
      collection={modelCollection}
      value={[model]}
      onChange={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onValueChange={(change) => {
        const selectedValue = change.value[0];
        if (selectedValue) {
          onChange(selectedValue);
        }
      }}
      {...(open !== undefined ? { open } : {})}
      onOpenChange={({ open: isOpen }) => {
        if (isOpen) setModelSearch("");
        onOpenChange?.(isOpen);
      }}
      loopFocus={true}
      scrollToIndexFn={scrollToListItem}
      highlightedValue={highlightedValue}
      onHighlightChange={(details) => {
        setHighlightedValue(details.highlightedValue);
      }}
      size={SELECT_SIZES[size]}
    >
      <Select.Trigger
        className="fix-hidden-inputs"
        width={TRIGGER_WIDTHS[size]}
        background="bg"
        borderRadius="lg"
        padding={0}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <Select.ValueText placeholder={selectValueText}>{() => selectValueText}</Select.ValueText>
      </Select.Trigger>
      {/* Only the rows scroll, below the search, so none passes behind it. */}
      <Select.Content overflow="hidden">
        <Field.Root asChild>
          <Box flexShrink={0}>
            <InputGroup
              startElement={<Search size={16} />}
              startOffset="-4px"
              background="bg.panel"
              width="calc(100%)"
              paddingY={1}
              borderBottom="1px solid"
              borderColor="border"
            >
              <Input
                variant="outline"
                borderWidth="0"
                focusVisibleRing="none"
                size="sm"
                placeholder="Search models"
                type="search"
                background="transparent"
                color="fg"
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
              />
            </InputGroup>
          </Box>
        </Field.Root>
        <Select.List data-testid="model-selector-list">
          {filteredGroups.length === 0 && modelSearch ? (
            <Text paddingX={2} paddingY={2} color="fg.muted" textStyle="xs">
              No models match your search.
            </Text>
          ) : null}
          {filteredGroups.map((group) => (
            <ModelOptionGroup key={group.provider} group={group} size={size} />
          ))}
        </Select.List>
        {showConfigureAction && <ConfigureModelsAction size={size} />}
      </Select.Content>
    </Select.Root>
  );

  if (!saysShutdown || size === "sm") return select;

  return (
    <VStack align="stretch" gap={1} width={TRIGGER_WIDTHS[size]} minWidth={0}>
      {select}
      <ModelShutdownSentence model={model} />
    </VStack>
  );
}
