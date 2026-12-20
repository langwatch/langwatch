import { Card } from "@langwatch/design-system/card";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Badge, HStack, Text, VStack } from "@langwatch/design-system/primitives";
/**
 * One evaluator template in the gallery: its name opens it in the editor, the box ticks it for
 * Turn on. A search hit also says where it is listed.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";

import {
  engineLabelOf,
  levelLabelOf,
  resultLabelOf,
  sectionsLineOf,
} from "../../model/online-evaluation-templates.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";

export function TemplateCard({
  template,
  href,
  isTicked,
  onTickedChange,
  showSections,
}: {
  template: EvaluatorTemplate;
  /** The editor address the name opens, unsaved. */
  href: string;
  isTicked: boolean;
  onTickedChange: (isTicked: boolean) => void;
  /** Says which use cases list it, as a search hit does. */
  showSections: boolean;
}) {
  const sections = sectionsLineOf(template);
  return (
    <Card
      padding="md"
      data-testid={`template-card-${template.id}`}
      title={
        <MonitorLink href={href} data-testid={`template-open-${template.id}`}>
          {template.name}
        </MonitorLink>
      }
      actions={
        <Checkbox
          size="sm"
          checked={isTicked}
          onCheckedChange={(details) => onTickedChange(details.checked === true)}
          inputProps={{ "aria-label": `Select ${template.name}` }}
        />
      }
      footer={
        <HStack gap={1.5} textStyle="xs" color="fg.muted" flexWrap="wrap">
          <Text as="span">{levelLabelOf(template)}</Text>
          <Text as="span" aria-hidden>
            ·
          </Text>
          <Text as="span">{resultLabelOf(template.judge)}</Text>
        </HStack>
      }
    >
      <VStack align="stretch" gap={2}>
        <HStack>
          <Badge size="sm" variant="subtle">
            {engineLabelOf(template.judge)}
          </Badge>
        </HStack>
        <Text textStyle="sm" color="fg.muted">
          {template.question}
        </Text>
        {showSections && sections && (
          <Text textStyle="xs" color="fg.subtle">
            From {sections}
          </Text>
        )}
      </VStack>
    </Card>
  );
}
