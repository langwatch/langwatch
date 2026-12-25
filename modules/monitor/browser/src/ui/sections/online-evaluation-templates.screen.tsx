import { CardGrid } from "@langwatch/design-system/card";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Box,
  Button,
  Flex,
  Grid,
  HStack,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SearchInput } from "@langwatch/design-system/search-input";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { HandledErrorAlert } from "@langwatch/error-views";
/**
 * `/:project/online-evaluations/templates`: how a new online evaluation starts. The rail lists the
 * templates and Your evaluators, and a card opens one in the editor; Describe it has Langy propose
 * one; Build your own opens the empty editor. Behind release_online_evaluations_editor.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { ArrowRight, ChevronRight } from "lucide-react";
import { useState } from "react";

import {
  useEvaluatorTemplates,
  useSavedEvaluators,
} from "../../behavior/use-evaluator-templates.ts";
import { holdDescription, newHandoffId } from "../../model/evaluation-proposal-handoff.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  describeHrefOf,
  gallerySectionOf,
  gallerySectionsOf,
  galleryTabOf,
  savedEvaluatorEditorHrefOf,
  savedEvaluatorsShownOf,
  templateEditorHrefOf,
  templatesShownOf,
  type GallerySection,
  type GalleryTab,
  type TemplateSection,
} from "../../model/online-evaluation-templates.ts";
import { ExplainUseCaseCard } from "../blocks/explain-use-case-card.tsx";
import { SavedEvaluatorCard } from "../blocks/saved-evaluator-card.tsx";
import { TemplateCard } from "../blocks/template-card.tsx";
import { TemplateSectionRail } from "../blocks/template-section-rail.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { DescribeEvaluation } from "./describe-evaluation.tsx";

const TABS: readonly { value: GalleryTab; label: string }[] = [
  { value: "templates", label: "Templates" },
  { value: "describe", label: "Describe it" },
];

/** The header: where this page is, the ways to start in the middle, Build your own at the right. */
function GalleryHeader({
  listHref,
  tab,
  onTab,
}: {
  listHref: string;
  tab: GalleryTab;
  onTab: (tab: GalleryTab) => void;
}) {
  return (
    <PageLayout.Header>
      <Grid
        templateColumns={{ base: "1fr auto", lg: "1fr auto 1fr" }}
        alignItems="center"
        gap={3}
        width="full"
        rowGap={2}
      >
        <HStack gap={1.5} minWidth={0}>
          <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
            <MonitorLink href={listHref}>Online evaluations</MonitorLink>
          </Text>
          <Box color="fg.subtle" flexShrink={0}>
            <ChevronRight size={14} aria-hidden />
          </Box>
          <Text
            as="span"
            textStyle="md"
            fontWeight="medium"
            whiteSpace="nowrap"
            data-testid="templates-title"
          >
            New online evaluation
          </Text>
        </HStack>
        <Box
          gridColumn={{ base: "1 / -1", lg: "2" }}
          gridRow={{ base: "2", lg: "1" }}
          justifySelf="center"
        >
          <SegmentedControl
            size="sm"
            items={TABS.map((item) => ({ value: item.value, label: item.label }))}
            value={tab}
            onValueChange={(details) => {
              const picked = TABS.find((item) => item.value === details.value);
              if (picked) onTab(picked.value);
            }}
            data-testid="templates-tabs"
          />
        </Box>
        <HStack justify="flex-end" gridColumn={{ base: "2", lg: "3" }} gridRow="1">
          <PageLayout.HeaderButton asChild data-testid="templates-build-own">
            <MonitorLink href={`${listHref}/new`}>
              Build your own <ArrowRight size={14} aria-hidden />
            </MonitorLink>
          </PageLayout.HeaderButton>
        </HStack>
      </Grid>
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
      <VStack align="start" gap={3} paddingY={2} data-testid="templates-none">
        <Text textStyle="sm" color="fg.muted">
          No template matches. Describe it above, or build your own to judge exactly what you need.
        </Text>
        <Button asChild size="sm" variant="outline">
          <MonitorLink href={`${listHref}/new`}>
            Build your own <ArrowRight size={14} aria-hidden />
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

/** The section picked, or every template the search finds, under Explain my use case. */
function TemplatePanel({
  templates,
  section,
  sectionLabel,
  search,
  listHref,
  onDescribe,
}: {
  templates: ReturnType<typeof useEvaluatorTemplates>;
  section: TemplateSection;
  sectionLabel: string;
  search: string;
  listHref: string;
  onDescribe: (search: string) => void;
}) {
  const shown = templatesShownOf({ templates: templates.data ?? [], section, search });
  return (
    <>
      <Box flexShrink={0}>
        <ExplainUseCaseCard search={search} onDescribe={() => onDescribe(search)} />
      </Box>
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
    </>
  );
}

/** The project's saved evaluators: a card starts a new online evaluation that reuses one. */
function SavedEvaluatorPanel({
  saved,
  search,
  listHref,
}: {
  saved: ReturnType<typeof useSavedEvaluators>;
  search: string;
  listHref: string;
}) {
  const shown = saved.entries ? savedEvaluatorsShownOf({ entries: saved.entries, search }) : [];
  return (
    <VStack align="stretch" gap={4} data-testid="saved-evaluators">
      <VStack align="stretch" gap={1}>
        <Text textStyle="md" fontWeight="semibold">
          Your evaluators
        </Text>
        <Text textStyle="sm" color="fg.muted">
          Run an evaluator you already have on another scope or schedule. The new online evaluation
          reuses it while you keep its judge as it is.
        </Text>
      </VStack>
      {saved.isError && !saved.entries && (
        <HandledErrorAlert error={saved.error} onRetry={saved.refetch} />
      )}
      {!saved.isError && !saved.entries && (
        <Skeleton height="160px" data-testid="saved-evaluators-loading" />
      )}
      {saved.entries && shown.length === 0 && (
        <Text textStyle="sm" color="fg.muted" data-testid="saved-evaluators-none">
          {saved.entries.length === 0
            ? "This project has no evaluator the editor can open yet. Start from a template, or describe it."
            : "No evaluator matches."}
        </Text>
      )}
      {shown.length > 0 && (
        <CardGrid columns={3} data-testid="saved-evaluator-grid">
          {shown.map((entry) => (
            <SavedEvaluatorCard
              key={entry.id}
              entry={entry}
              href={savedEvaluatorEditorHrefOf({ listHref, evaluatorId: entry.id })}
            />
          ))}
        </CardGrid>
      )}
    </VStack>
  );
}

/** The rail and what it picks: a group of templates, or the project's saved evaluators. */
function Gallery({
  projectId,
  listHref,
  onDescribe,
}: {
  projectId: string;
  listHref: string;
  onDescribe: (search: string) => void;
}) {
  const host = useMonitorHost();
  const templates = useEvaluatorTemplates({ projectId });
  const saved = useSavedEvaluators({ projectId });
  const [section, setSection] = useState<GallerySection>(() =>
    gallerySectionOf(host.route().query.use),
  );
  const [search, setSearch] = useState("");

  const entries = gallerySectionsOf({
    templates: templates.data ?? [],
    evaluatorCount: saved.entries?.length,
  });
  const searchLabel = section === "evaluators" ? "Search your evaluators" : "Search all templates";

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
        search={
          <SearchInput
            size="sm"
            placeholder={searchLabel}
            aria-label={searchLabel}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            data-testid="template-search"
          />
        }
      />
      <VStack
        align="stretch"
        gap={4}
        flex={1}
        minWidth={0}
        overflowY="auto"
        background="bg.surface"
        paddingX={{ base: 4, md: 7 }}
        paddingY={5}
      >
        {section === "evaluators" ? (
          <SavedEvaluatorPanel saved={saved} search={search} listHref={listHref} />
        ) : (
          <TemplatePanel
            templates={templates}
            section={section}
            sectionLabel={entries.find((entry) => entry.section === section)?.label ?? ""}
            search={search}
            listHref={listHref}
            onDescribe={onDescribe}
          />
        )}
      </VStack>
    </Flex>
  );
}

export default function OnlineEvaluationTemplatesScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const { tab: named, draft } = host.route().query;
  const tab = galleryTabOf(named);
  if (!projectId || !projectSlug) return null;
  const listHref = `/${projectSlug}/online-evaluations`;
  const describe = (words: string) => {
    const draftId = newHandoffId();
    holdDescription({ id: draftId, projectId, words });
    host.navigate(describeHrefOf({ listHref, draftId }));
  };
  const openTab = (picked: GalleryTab) => {
    if (picked === "describe") describe("");
    else host.navigate(`${listHref}/templates`);
  };
  return (
    <>
      <GalleryHeader listHref={listHref} tab={tab} onTab={openTab} />
      {tab === "templates" && (
        <Gallery
          projectId={projectId}
          listHref={listHref}
          onDescribe={(search) => describe(search.trim())}
        />
      )}
      {tab === "describe" && (
        <DescribeEvaluation
          key={`${projectId}:${draft ?? ""}`}
          projectId={projectId}
          listHref={listHref}
          draftId={draft}
        />
      )}
    </>
  );
}
