import { Card } from "@langwatch/design-system/card";
import { Badge, Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
/**
 * One evaluator template in the gallery: the whole card opens it in the editor, unsaved, so the
 * member reads what it does before turning it on. A search hit marks the words typed; a template
 * LangWatch tested says so with its accuracy.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type {
  EvaluatorTemplate,
  EvaluatorTemplateJudge,
  EvaluatorTemplateResult,
} from "@langwatch/evaluator-contract";
import { Brain, Code, ShieldCheck, Sigma, Zap, type LucideIcon } from "lucide-react";
import { Fragment } from "react";

import {
  accuracyPercentOf,
  audienceOf,
  engineChipOf,
  hiddenMatchOf,
  markedPartsOf,
  templateResultOf,
  testedModelOf,
} from "../../model/online-evaluation-templates.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";

const ENGINE_ICONS: Readonly<Record<EvaluatorTemplateJudge["engine"], LucideIcon>> = {
  llm_judge: Brain,
  decision: Zap,
  code: Code,
  query: Sigma,
};

/** The text with the words the search typed marked. */
function Marked({ text, search }: { text: string; search: string }) {
  return (
    <>
      {markedPartsOf({ text, search }).map((part, index) =>
        part.marked ? (
          <Box as="mark" key={index} bg="orange.subtle" color="orange.fg" borderRadius="sm">
            {part.text}
          </Box>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

export function TemplateCard({
  template,
  href,
  search,
  showsAudience,
  result = templateResultOf(template),
}: {
  template: EvaluatorTemplate;
  /** The editor address the card opens, unsaved. */
  href: string;
  search: string;
  /** Says whom the template is for, where the list holds more than one use case. */
  showsAudience: boolean;
  result?: EvaluatorTemplateResult | undefined;
}) {
  const engine = engineChipOf(template.judge);
  const EngineIcon = ENGINE_ICONS[template.judge.engine];
  const hiddenMatch = hiddenMatchOf({ template, search });
  const testedModel = result && testedModelOf({ template, result });
  const audience = showsAudience ? audienceOf(template) : [];
  return (
    <Card
      padding="md"
      data-testid={`template-card-${template.id}`}
      opener={
        <MonitorLink
          href={href}
          aria-label={`Open ${template.name}`}
          data-testid={`template-open-${template.id}`}
        />
      }
    >
      <VStack align="stretch" gap={2} height="full">
        <HStack align="flex-start" gap={3}>
          <HStack gap={2} rowGap={1} flexWrap="wrap" flex={1} minWidth={0}>
            <Badge size="md" variant="subtle" colorPalette={engine.palette} borderRadius="full">
              <EngineIcon size={12} aria-hidden />
              {engine.name}
            </Badge>
            <Text textStyle="md" fontWeight="medium">
              <Marked text={template.name} search={search} />
            </Text>
            {result && (
              <HStack gap={1} textStyle="xs" color="fg.muted" whiteSpace="nowrap">
                <ShieldCheck size={12} aria-hidden />
                Tested by LangWatch{testedModel ? ` with ${testedModel}` : ""}
              </HStack>
            )}
          </HStack>
          {result && (
            <Badge size="md" variant="subtle" colorPalette="green" flexShrink={0}>
              {accuracyPercentOf(result)}% accuracy
            </Badge>
          )}
        </HStack>
        <Text textStyle="sm" color="fg.muted" flex={1}>
          <Marked text={template.question} search={search} />
        </Text>
        {hiddenMatch ? (
          <Text textStyle="xs" color="fg.muted" data-testid={`template-match-${template.id}`}>
            Matches <Marked text={hiddenMatch} search={search} />
          </Text>
        ) : null}
        {audience.length > 0 && (
          <HStack gap={1.5} flexWrap="wrap" data-testid={`template-audience-${template.id}`}>
            <Text as="span" textStyle="xs" color="fg.muted">
              For
            </Text>
            {audience.map((name) => (
              <Badge key={name} size="sm" variant="outline" colorPalette="gray">
                <Marked text={name} search={search} />
              </Badge>
            ))}
          </HStack>
        )}
      </VStack>
    </Card>
  );
}
