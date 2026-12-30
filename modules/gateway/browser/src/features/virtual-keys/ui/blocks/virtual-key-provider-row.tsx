import { Checkbox } from "@langwatch/design-system/checkbox";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { Box, Button, HStack, Text, VStack, Wrap } from "@langwatch/design-system/primitives";
import { modelProviderIcons } from "@langwatch/design-system/provider-icons";
import { ProviderScopeChips } from "@langwatch/design-system/provider-scope-chips";
import { isPickableCatalogModel } from "@langwatch/model-provider-contract";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import type {
  EligibleModelProvider,
  OrgModelProvider,
} from "../../model/eligible-model-providers.ts";

/** The models a key may be limited to; one no picker offers stays only while ticked. */
function providerModels(
  provider: OrgModelProvider | undefined,
  modelsAllowed: readonly string[],
): string[] {
  if (!provider) return [];
  const registry = (provider.models ?? []).filter((model) => {
    const wireId = `${provider.provider}/${model}`;
    return isPickableCatalogModel(wireId) || modelsAllowed.includes(wireId);
  });
  const custom = (provider.customModels ?? []).map((m) => m.modelId);
  return [...new Set([...registry, ...custom])];
}

/**
 * One provider row: checkbox, origin chips, expandable per-model
 * restriction list. Restrictions are keyed by vendor wire id
 * (`vendor/model`), so two rows of the same vendor share one restriction.
 */
export function ProviderRow({
  mp,
  raw,
  allProviders,
  checked,
  onCheck,
  scopeName,
  modelsAllowed,
  onModelsAllowedChange,
}: {
  mp: EligibleModelProvider;
  raw: OrgModelProvider | undefined;
  allProviders: boolean;
  checked: boolean;
  onCheck: (checked: boolean) => void;
  scopeName: string | undefined;
  modelsAllowed: string[];
  onModelsAllowedChange: (next: string[]) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const models = providerModels(raw, modelsAllowed);
  const prefix = `${mp.provider}/`;
  const pickedForProvider = modelsAllowed.filter((m) => m.startsWith(prefix));
  const pickedSet = new Set(pickedForProvider);

  const toggleModel = (bareModel: string, modelChecked: boolean) => {
    const wireId = `${prefix}${bareModel}`;
    const rest = modelsAllowed.filter((m) => m !== wireId);
    onModelsAllowedChange(modelChecked ? [...rest, wireId] : rest);
  };

  const icon =
    mp.provider in modelProviderIcons
      ? modelProviderIcons[mp.provider as keyof typeof modelProviderIcons]
      : null;

  return (
    <VStack align="stretch" gap={0} borderWidth="1px" borderColor="border.subtle" borderRadius="md">
      <HStack paddingX={2} paddingY={1.5} gap={2}>
        <Checkbox
          size="sm"
          checked={checked}
          disabled={allProviders}
          onCheckedChange={(d: { checked: unknown }) => onCheck(d.checked === true)}
          inputProps={{ "aria-label": mp.label }}
          data-testid={`vk-provider-${mp.id}`}
        />
        <Box
          width="16px"
          height="16px"
          flexShrink={0}
          display="flex"
          alignItems="center"
          justifyContent="center"
          css={{ "& > svg": { width: "100%", height: "100%" } }}
        >
          {icon}
        </Box>
        <Text fontSize="sm" fontWeight="medium">
          {mp.label}
        </Text>
        <Box flex={1} />
        <ProviderScopeChips
          size="xs"
          scopes={[
            {
              scopeType: mp.definedAt.scopeType,
              scopeId: mp.definedAt.scopeId,
              name: scopeName,
            },
          ]}
        />
        {models.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="2xs"
            color="fg.muted"
            onClick={() => setExpanded((e) => !e)}
            aria-expanded={expanded}
            data-testid={`vk-provider-${mp.id}-models-toggle`}
          >
            <HStack gap={0.5}>
              {expanded ? (
                <ChevronDown size={12} aria-hidden />
              ) : (
                <ChevronRight size={12} aria-hidden />
              )}
              <Text fontSize="xs">
                {pickedForProvider.length > 0
                  ? `${pickedForProvider.length} of ${models.length} models`
                  : `${models.length} ${models.length === 1 ? "model" : "models"}`}
              </Text>
            </HStack>
          </Button>
        )}
      </HStack>
      {expanded && models.length > 0 && (
        <Box borderTopWidth="1px" borderColor="border.subtle" paddingX={2} paddingY={2}>
          <Text fontSize="2xs" color="fg.muted" marginBottom={1.5}>
            {pickedForProvider.length === 0
              ? "All models allowed. Check models to restrict."
              : "Only the checked models are allowed."}
          </Text>
          <Wrap gap={2}>
            {models.map((model) => (
              <Checkbox
                key={model}
                size="sm"
                checked={pickedSet.has(`${prefix}${model}`)}
                onCheckedChange={(d: { checked: unknown }) =>
                  toggleModel(model, d.checked === true)
                }
                inputProps={{ "aria-label": `${prefix}${model}` }}
                data-testid={`vk-model-${prefix}${model}`}
              >
                <InlineCode>{model}</InlineCode>
              </Checkbox>
            ))}
          </Wrap>
        </Box>
      )}
    </VStack>
  );
}
