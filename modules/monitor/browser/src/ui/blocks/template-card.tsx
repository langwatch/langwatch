import { Card } from "@langwatch/design-system/card";
import { Badge, Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
/**
 * One evaluator template in the gallery: the whole card opens it in the editor, unsaved, so the
 * member reads what it does before turning it on. A search hit marks the words typed and says
 * where the template is listed.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate, EvaluatorTemplateJudge } from "@langwatch/evaluator-contract";
import { ArrowRight, Brain, Code, Sigma, Zap, type LucideIcon } from "lucide-react";
import { Fragment } from "react";

import {
  engineChipOf,
  hiddenMatchOf,
  levelLabelOf,
  markedPartsOf,
  resultLabelOf,
  sectionNamesOf,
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
}: {
  template: EvaluatorTemplate;
  /** The editor address the card opens, unsaved. */
  href: string;
  /** What the search typed; a search hit also says which use cases list it. */
  search: string;
}) {
  const engine = engineChipOf(template.judge);
  const EngineIcon = ENGINE_ICONS[template.judge.engine];
  const isSearch = search.trim().length > 0;
  const hiddenMatch = hiddenMatchOf({ template, search });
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
      <VStack align="stretch" gap={2} height="full" className="group">
        <HStack justify="space-between" gap={2}>
          <Badge size="md" variant="subtle" colorPalette={engine.palette} borderRadius="full">
            <EngineIcon size={12} aria-hidden />
            {engine.name}
          </Badge>
          <Box
            color="fg.subtle"
            opacity={0}
            transition="opacity 150ms ease"
            _groupHover={{ opacity: 1 }}
            aria-hidden
          >
            <ArrowRight size={16} />
          </Box>
        </HStack>
        <Text textStyle="md" fontWeight="medium" lineHeight="1.35">
          <Marked text={template.name} search={search} />
        </Text>
        <Text textStyle="sm" color="fg.muted" flex={1}>
          <Marked text={template.question} search={search} />
        </Text>
        {hiddenMatch ? (
          <Text textStyle="xs" color="fg.muted" data-testid={`template-match-${template.id}`}>
            Matches <Marked text={hiddenMatch} search={search} />
          </Text>
        ) : null}
        {isSearch && sectionNamesOf(template).length > 0 ? (
          <HStack gap={1.5} flexWrap="wrap" data-testid={`template-sections-${template.id}`}>
            <Text as="span" textStyle="xs" color="fg.muted">
              From
            </Text>
            {sectionNamesOf(template).map((name) => (
              <Badge key={name} size="sm" variant="outline" colorPalette="gray">
                <Marked text={name} search={search} />
              </Badge>
            ))}
          </HStack>
        ) : (
          <HStack
            gap={1.5}
            textStyle="xs"
            color="fg.muted"
            flexWrap="wrap"
            borderTopWidth="1px"
            borderColor="border.muted"
            paddingTop={2.5}
            marginTop={1}
          >
            <Text as="span">{levelLabelOf(template)}</Text>
            <Text as="span" aria-hidden>
              ·
            </Text>
            <Text as="span">{resultLabelOf(template.judge)}</Text>
          </HStack>
        )}
      </VStack>
    </Card>
  );
}
