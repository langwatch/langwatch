import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorDefinition,
  type EvaluatorTypes,
} from "@langwatch/evaluator-contract";
import { LuExternalLink } from "react-icons/lu";

import type { EvaluatorCategoryId } from "./evaluator-category-picker.tsx";

type EvaluatorPickerCategory = EvaluatorCategoryId | "ignored";

/**
 * A deliberate product taxonomy. Exhaustiveness against the contract means a
 * newly-shipped evaluator cannot silently disappear from the picker.
 */
const evaluatorCategoryMap: Record<EvaluatorTypes, EvaluatorPickerCategory> = {
  "langevals/exact_match": "expected_answer",
  "langevals/llm_answer_match": "expected_answer",
  "ragas/factual_correctness": "expected_answer",
  "ragas/rouge_score": "expected_answer",
  "ragas/bleu_score": "expected_answer",
  "langevals/llm_boolean": "llm_judge",
  "langevals/llm_score": "llm_judge",
  "langevals/llm_category": "llm_judge",
  "ragas/rubrics_based_scoring": "llm_judge",
  "ragas/faithfulness": "rag",
  "ragas/response_relevancy": "rag",
  "ragas/response_context_recall": "rag",
  "ragas/response_context_precision": "rag",
  "ragas/context_f1": "rag",
  "langevals/sentiment": "quality",
  "lingua/language_detection": "quality",
  "ragas/summarization_score": "quality",
  "langevals/valid_format": "quality",
  "langevals/query_resolution": "quality",
  "ragas/sql_query_equivalence": "quality",
  "presidio/pii_detection": "safety",
  "langwatch/api_keys_and_secrets_detection": "safety",
  "azure/prompt_injection": "safety",
  "azure/jailbreak": "safety",
  "azure/content_safety": "safety",
  "openai/moderation": "safety",
  "langevals/competitor_blocklist": "safety",
  "langevals/competitor_llm": "safety",
  "langevals/competitor_llm_function_call": "safety",
  "langevals/off_topic": "safety",
  "langevals/basic": "ignored",
  "langevals/similarity": "ignored",
  "langevals/pairwise_compare": "ignored",
  "langevals/select_best_compare": "ignored",
  "ragas/context_precision": "ignored",
  "ragas/context_recall": "ignored",
};

export type EvaluatorAvailability = {
  missingEnvVars?: readonly string[];
  /** `upgrade`: a paid plan enables it, so the card links to the plans page; `link`: elsewhere. */
  unavailable?: {
    reason: string;
    howToEnable: string;
    upgrade?: boolean | undefined;
    link?: { label: string; href: string } | undefined;
  };
};

export type EvaluatorTypePickerProps = {
  category?: EvaluatorCategoryId;
  availability?: Readonly<Partial<Record<string, EvaluatorAvailability>>>;
  onSelect: (evaluatorType: EvaluatorTypes) => void;
  onConfigureAzureSafety?: () => void;
  onUpgradePlan?: () => void;
  evaluators?: Readonly<Partial<Record<EvaluatorTypes, EvaluatorDefinition>>>;
};

export function EvaluatorTypePicker({
  category,
  availability,
  onSelect,
  onConfigureAzureSafety,
  onUpgradePlan,
  evaluators = AVAILABLE_EVALUATORS,
}: EvaluatorTypePickerProps) {
  const evaluatorTypes = (Object.keys(evaluatorCategoryMap) as EvaluatorTypes[]).filter(
    (evaluatorType) =>
      evaluatorCategoryMap[evaluatorType] === category && evaluators[evaluatorType],
  );

  return (
    <VStack gap={4} align="stretch" flex={1} overflow="hidden">
      <Text color="fg.muted" fontSize="sm" paddingX={6} paddingTop={4}>
        Select an evaluator to configure and save.
      </Text>
      <VStack gap={3} align="stretch" paddingX={6} paddingBottom={4} overflowY="auto">
        {evaluatorTypes.map((evaluatorType) => {
          const evaluator = evaluators[evaluatorType]!;
          const available = availability?.[evaluatorType];
          const unavailable = available?.unavailable;
          const isAzureEvaluator = evaluatorType.startsWith("azure/");
          const isDisabled =
            Boolean(unavailable) ||
            (isAzureEvaluator && (available?.missingEnvVars?.length ?? 0) > 0);

          return (
            <EvaluatorTypeCard
              key={evaluatorType}
              evaluatorType={evaluatorType}
              name={evaluator.name}
              description={evaluator.description}
              disabled={isDisabled}
              disabledTooltip={disabledTooltipFor({ unavailable, isDisabled })}
              disabledNote={
                unavailable ? `${unavailable.reason} ${unavailable.howToEnable}` : undefined
              }
              disabledCta={disabledCtaFor({
                isDisabled,
                unavailable,
                onConfigureAzureSafety,
                onUpgradePlan,
              })}
              onClick={() => onSelect(evaluatorType)}
            />
          );
        })}
      </VStack>
    </VStack>
  );
}

function disabledTooltipFor({
  unavailable,
  isDisabled,
}: {
  unavailable: { reason: string; howToEnable: string } | undefined;
  isDisabled: boolean;
}): string | undefined {
  if (unavailable) return `${unavailable.reason} ${unavailable.howToEnable}`;
  if (isDisabled) return "Configure Azure Safety provider in Settings → Model Providers";
  return undefined;
}

type DisabledCta = { label: string } & ({ onClick: () => void } | { href: string });

/** The link a disabled card offers: where to enable it, the plans, or Azure Safety's setup. */
function disabledCtaFor({
  isDisabled,
  unavailable,
  onConfigureAzureSafety,
  onUpgradePlan,
}: {
  isDisabled: boolean;
  unavailable: EvaluatorAvailability["unavailable"];
  onConfigureAzureSafety: (() => void) | undefined;
  onUpgradePlan: (() => void) | undefined;
}): DisabledCta | undefined {
  if (unavailable?.link) return unavailable.link;
  if (unavailable?.upgrade && onUpgradePlan) return { label: "See plans", onClick: onUpgradePlan };
  if (isDisabled && !unavailable && onConfigureAzureSafety) {
    return { label: "Configure Azure Safety", onClick: onConfigureAzureSafety };
  }
  return undefined;
}

function EvaluatorTypeCard({
  evaluatorType,
  name,
  description,
  disabled,
  disabledTooltip,
  disabledNote,
  disabledCta,
  onClick,
}: {
  evaluatorType: string;
  name: string;
  description: string;
  disabled: boolean;
  disabledTooltip?: string;
  /** Why the card is disabled, shown on it rather than only on hover. */
  disabledNote?: string | undefined;
  disabledCta?: DisabledCta | undefined;
  onClick: () => void;
}) {
  const testId = `evaluator-type-${evaluatorType.replace("/", "-")}`;

  return (
    <Box
      as={disabled ? "div" : "button"}
      title={disabled ? disabledTooltip : undefined}
      onClick={disabled ? undefined : onClick}
      padding={4}
      borderRadius="lg"
      border="1px solid"
      borderColor="border"
      bg={disabled ? "bg.subtle" : "bg.panel"}
      color={disabled ? "fg.subtle" : undefined}
      cursor={disabled ? "default" : "pointer"}
      textAlign="left"
      width="full"
      _hover={disabled ? undefined : { borderColor: "green.muted", bg: "green.subtle" }}
      transition="all 0.15s"
      data-testid={testId}
      data-disabled={disabled ? "true" : undefined}
    >
      <VStack align="start" gap={2}>
        <Text fontWeight="500" fontSize="sm">
          {name}
        </Text>
        <Text fontSize="xs" color={disabled ? "fg.subtle" : "fg.muted"} lineClamp={2}>
          {description}
        </Text>
        {disabledNote && (
          <Text fontSize="xs" color="fg.muted" data-testid={`${testId}-unavailable`}>
            {disabledNote}
          </Text>
        )}
        {disabledCta && <DisabledCtaButton cta={disabledCta} testId={`${testId}-cta`} />}
      </VStack>
    </Box>
  );
}

const DISABLED_CTA_STYLE = {
  variant: "plain",
  size: "xs",
  height: "auto",
  padding: 0,
  color: "orange.fg",
  fontSize: "xs",
  fontWeight: "500",
} as const;

function DisabledCtaButton({ cta, testId }: { cta: DisabledCta; testId: string }) {
  const label = (
    <HStack gap={1}>
      <Text>{cta.label}</Text>
      <LuExternalLink size={12} />
    </HStack>
  );
  if ("href" in cta) {
    return (
      <Button {...DISABLED_CTA_STYLE} asChild data-testid={testId}>
        <a href={cta.href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      </Button>
    );
  }
  return (
    <Button
      {...DISABLED_CTA_STYLE}
      onClick={(event) => {
        event.stopPropagation();
        cta.onClick();
      }}
      data-testid={testId}
    >
      {label}
    </Button>
  );
}
