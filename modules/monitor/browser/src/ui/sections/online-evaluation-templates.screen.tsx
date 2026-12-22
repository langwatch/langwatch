import { CardGrid } from "@langwatch/design-system/card";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Box,
  Button,
  Flex,
  HStack,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SearchInput } from "@langwatch/design-system/search-input";
import { HandledErrorAlert } from "@langwatch/error-views";
/**
 * `/:project/online-evaluations/templates`: the template showroom. A card opens its template in
 * the editor; "Skip, build your own" opens it empty. Behind release_online_evaluations_editor.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { ArrowRight, ChevronRight } from "lucide-react";
import { useState } from "react";

import { useEvaluatorTemplates } from "../../behavior/use-evaluator-templates.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  gallerySectionOf,
  gallerySectionsOf,
  templateEditorHrefOf,
  templatesShownOf,
  type GallerySection,
} from "../../model/online-evaluation-templates.ts";
import { TemplateCard } from "../blocks/template-card.tsx";
import { TemplateSectionRail } from "../blocks/template-section-rail.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";

/** The header: where this page is, and the way past the templates to the empty editor. */
function GalleryHeader({ listHref }: { listHref: string }) {
  return (
    <PageLayout.Header
      actions={
        <PageLayout.HeaderButton asChild data-testid="templates-build-own">
          <MonitorLink href={`${listHref}/new`}>
            Skip, build your own <ArrowRight size={14} aria-hidden />
          </MonitorLink>
        </PageLayout.HeaderButton>
      }
    >
      <HStack gap={1.5} minWidth={0}>
        <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
          <MonitorLink href={listHref}>Online evaluations</MonitorLink>
        </Text>
        <Box color="fg.subtle" flexShrink={0}>
          <ChevronRight size={14} aria-hidden />
        </Box>
        <Text as="span" textStyle="md" fontWeight="medium" whiteSpace="nowrap">
          New online evaluation
        </Text>
      </HStack>
    </PageLayout.Header>
  );
}

/** What the grid is showing, over it: the section's name, or the search and how many it found. */
function ShownHeading({
  search,
  count,
  sectionLabel,
}: {
  search: string;
  count: number;
  sectionLabel: string;
}) {
  const noun = count === 1 ? "template" : "templates";
  if (search.trim().length === 0) {
    return (
      <HStack gap={2} alignItems="baseline">
        <Text textStyle="md" fontWeight="semibold">
          {sectionLabel}
        </Text>
        <Text textStyle="sm" color="fg.muted">
          {count} {noun}
        </Text>
      </HStack>
    );
  }
  return (
    <HStack gap={2} alignItems="baseline" data-testid="template-search-heading">
      <Text textStyle="md" fontWeight="semibold">
        {count} {noun} for “{search.trim()}”
      </Text>
      <Text textStyle="sm" color="fg.muted">
        across all use cases
      </Text>
    </HStack>
  );
}

function TemplateGrid({
  templates,
  listHref,
  search,
}: {
  templates: readonly EvaluatorTemplate[];
  listHref: string;
  search: string;
}) {
  if (templates.length === 0) {
    return (
      <VStack align="start" gap={3} paddingY={6} data-testid="templates-none">
        <Text textStyle="sm" color="fg.muted">
          No template matches. Build your own to judge exactly what you need.
        </Text>
        <Button asChild size="sm" variant="outline">
          <MonitorLink href={`${listHref}/new`}>
            Skip, build your own <ArrowRight size={14} aria-hidden />
          </MonitorLink>
        </Button>
      </VStack>
    );
  }
  return (
    <CardGrid columns={3} data-testid="template-grid">
      {templates.map((template) => (
        <TemplateCard
          key={template.id}
          template={template}
          href={templateEditorHrefOf({ listHref, templateId: template.id })}
          search={search}
        />
      ))}
    </CardGrid>
  );
}

function TemplateGallery({ projectId, projectSlug }: { projectId: string; projectSlug: string }) {
  const host = useMonitorHost();
  const listHref = `/${projectSlug}/online-evaluations`;
  const templates = useEvaluatorTemplates({ projectId });
  const [section, setSection] = useState<GallerySection>(() =>
    gallerySectionOf(host.route().query.use),
  );
  const [search, setSearch] = useState("");

  const all = templates.data ?? [];
  const entries = gallerySectionsOf(all);
  const shown = templatesShownOf({ templates: all, section, search });
  const sectionLabel = entries.find((entry) => entry.section === section)?.label ?? "";

  return (
    <Flex flex={1} minHeight={0} width="full" direction={{ base: "column", md: "row" }}>
      <TemplateSectionRail
        base={`${listHref}/templates`}
        entries={entries}
        section={section}
        onPick={(picked) => {
          setSection(picked);
          setSearch("");
        }}
      />
      <VStack
        align="stretch"
        gap={5}
        flex={1}
        minWidth={0}
        overflowY="auto"
        paddingX={{ base: 4, md: 8 }}
        paddingY={6}
      >
        <VStack align="stretch" gap={1}>
          <Text textStyle="xl" fontWeight="semibold">
            Start from a template
          </Text>
          <Text textStyle="sm" color="fg.muted">
            Open one to see what it checks and try it on your traces before you turn it on.
          </Text>
        </VStack>
        <SearchInput
          size="md"
          maxWidth="480px"
          placeholder="Search templates: hallucination, jailbreak, frustration…"
          aria-label="Search all templates"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          data-testid="template-search"
        />
        {templates.isError && !templates.data && (
          <HandledErrorAlert error={templates.error} onRetry={() => void templates.refetch()} />
        )}
        {!templates.isError && !templates.data && (
          <Skeleton height="160px" data-testid="templates-loading" />
        )}
        {templates.data && (
          <VStack align="stretch" gap={3}>
            <ShownHeading search={search} count={shown.length} sectionLabel={sectionLabel} />
            <TemplateGrid templates={shown} listHref={listHref} search={search} />
          </VStack>
        )}
      </VStack>
    </Flex>
  );
}

export default function OnlineEvaluationTemplatesScreen() {
  const { projectId, projectSlug } = useMonitorHost().scope();
  if (!projectId || !projectSlug) return null;
  return (
    <>
      <GalleryHeader listHref={`/${projectSlug}/online-evaluations`} />
      <TemplateGallery projectId={projectId} projectSlug={projectSlug} />
    </>
  );
}
