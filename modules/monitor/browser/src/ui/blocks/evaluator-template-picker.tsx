import { PageLayout } from "@langwatch/design-system/page-layout";
import { Popover } from "@langwatch/design-system/popover";
import { Button, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { SearchInput } from "@langwatch/design-system/search-input";
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { LayoutTemplate } from "lucide-react";
import { useState } from "react";

import { templatesShownOf } from "../../model/online-evaluation-templates.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";

/** Starts a new evaluator from a template, searched by what it checks. */
export function EvaluatorTemplatePicker({
  templates,
  retry,
  hrefOf,
}: {
  /** Undefined until they are read. */
  templates: readonly EvaluatorTemplate[] | undefined;
  /** Set when they could not be read. */
  retry?: (() => void) | undefined;
  hrefOf: (templateId: string) => string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  // A deterministic template reads a column of its query, which an evaluator alone does not have.
  const offered = (templates ?? []).filter(({ judge }) => judge.engine !== "query");
  const shown = templatesShownOf({ templates: offered, section: "all", search });
  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={({ open }) => setIsOpen(open)}
      positioning={{ placement: "bottom-end" }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>
        <PageLayout.HeaderButton data-testid="evaluator-templates">
          <LayoutTemplate size={14} /> Templates
        </PageLayout.HeaderButton>
      </Popover.Trigger>
      <Popover.Content width="380px" aria-label="Templates">
        <Popover.Body padding={2}>
          <VStack align="stretch" gap={2}>
            <SearchInput
              size="sm"
              placeholder="Search templates"
              aria-label="Search templates"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <VStack align="stretch" gap={0} maxHeight="360px" overflowY="auto">
              {!templates && !retry && <Skeleton height="120px" />}
              {!templates && retry && (
                <Button size="xs" variant="ghost" onClick={retry}>
                  Couldn't read the templates. Retry
                </Button>
              )}
              {templates && shown.length === 0 && (
                <Text textStyle="sm" color="fg.muted" padding={2}>
                  No template matches.
                </Text>
              )}
              {shown.map((template) => (
                <MonitorLink
                  key={template.id}
                  href={hrefOf(template.id)}
                  onClick={() => setIsOpen(false)}
                  data-testid={`evaluator-template-${template.id}`}
                >
                  <VStack
                    align="stretch"
                    gap={0}
                    paddingX={2}
                    paddingY={1.5}
                    borderRadius="md"
                    _hover={{ bg: "bg.muted" }}
                  >
                    <Text textStyle="sm" fontWeight="medium">
                      {template.name}
                    </Text>
                    <Text textStyle="xs" color="fg.muted">
                      {template.question}
                    </Text>
                  </VStack>
                </MonitorLink>
              ))}
            </VStack>
          </VStack>
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}
