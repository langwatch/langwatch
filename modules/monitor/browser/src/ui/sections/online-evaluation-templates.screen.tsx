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
 * `/:project/online-evaluations/templates`: how a new online evaluation starts. Templates (a card
 * opens one in the editor), Your evaluators (a saved evaluator, reused) or Describe it (Langy
 * proposes one); Build your own opens the empty editor. Behind release_online_evaluations_editor.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { ArrowRight, ChevronRight } from "lucide-react";
import { useState } from "react";

import {
  useEvaluatorTemplates,
  useSavedEvaluators,
} from "../../behavior/use-evaluator-templates.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  gallerySectionOf,
  gallerySectionsOf,
  galleryModeOf,
  galleryTabOf,
  galleryTitleOf,
  savedEvaluatorEditorHrefOf,
  savedEvaluatorsShownOf,
  templateEditorHrefOf,
  templatesShownOf,
  type GallerySection,
  type GalleryMode,
  type GalleryTab,
} from "../../model/online-evaluation-templates.ts";
import { ExplainUseCaseCard } from "../blocks/explain-use-case-card.tsx";
import { SavedEvaluatorCard } from "../blocks/saved-evaluator-card.tsx";
import { TemplateCard } from "../blocks/template-card.tsx";
import { TemplateSectionRail } from "../blocks/template-section-rail.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { DescribeEvaluation } from "./describe-evaluation.tsx";

const TABS: readonly { value: GalleryTab; label: string }[] = [
  { value: "templates", label: "Templates" },
  { value: "evaluators", label: "Your evaluators" },
  { value: "describe", label: "Describe it" },
];

/** The header: where this page is, the ways to start in the middle, Build your own at the right. */
function GalleryHeader({
  title,
  listHref,
  tab,
  onTab,
}: {
  title: string;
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
            {title}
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

/** The main column's title, line and search. */
function MainHead({
  title,
  line,
  search,
  placeholder,
  label,
  onSearch,
}: {
  title: string;
  line: string;
  search: string;
  placeholder: string;
  label: string;
  onSearch: (search: string) => void;
}) {
  return (
    <>
      <VStack align="stretch" gap={1}>
        <Text textStyle="xl" fontWeight="semibold">
          {title}
        </Text>
        <Text textStyle="sm" color="fg.muted">
          {line}
        </Text>
      </VStack>
      <SearchInput
        size="md"
        maxWidth="480px"
        placeholder={placeholder}
        aria-label={label}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        data-testid="template-search"
      />
    </>
  );
}

function TemplateGallery({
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
        search={
          <SearchInput
            size="sm"
            placeholder="Search all templates"
            aria-label="Search all templates"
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
      </VStack>
    </Flex>
  );
}

/** The project's saved evaluators: a card starts a new online evaluation that reuses one. */
function SavedEvaluators({ projectId, listHref }: { projectId: string; listHref: string }) {
  const saved = useSavedEvaluators({ projectId });
  const [search, setSearch] = useState("");
  const shown = saved.entries ? savedEvaluatorsShownOf({ entries: saved.entries, search }) : [];

  return (
    <VStack
      align="stretch"
      gap={5}
      flex={1}
      minWidth={0}
      overflowY="auto"
      background="bg.surface"
      paddingX={{ base: 4, md: 8 }}
      paddingY={6}
      data-testid="saved-evaluators"
    >
      <MainHead
        title="Start from one of your evaluators"
        line="Run an evaluator you already have on another scope or schedule. The new online evaluation reuses it while you keep its judge as it is."
        search={search}
        placeholder="Search your evaluators"
        label="Search your evaluators"
        onSearch={setSearch}
      />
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

/** `mode` (or `?mode=guardrail`) opens the catalogue to start a guardrail, on Security. */
export default function OnlineEvaluationTemplatesScreen({ mode }: { mode?: GalleryMode } = {}) {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const shownMode = mode ?? galleryModeOf(host.route().query.mode);
  const [tab, setTab] = useState<GalleryTab>(() => galleryTabOf(host.route().query.tab));
  const [describeFrom, setDescribeFrom] = useState("");
  if (!projectId || !projectSlug) return null;
  const listHref = `/${projectSlug}/online-evaluations`;
  return (
    <>
      <GalleryHeader
        title={galleryTitleOf(shownMode)}
        listHref={listHref}
        tab={tab}
        onTab={setTab}
      />
      {tab === "templates" && (
        <TemplateGallery
          projectId={projectId}
          listHref={listHref}
          onDescribe={(search) => {
            setDescribeFrom(search.trim());
            setTab("describe");
          }}
        />
      )}
      {tab === "evaluators" && <SavedEvaluators projectId={projectId} listHref={listHref} />}
      {tab === "describe" && (
        <DescribeEvaluation projectId={projectId} listHref={listHref} initial={describeFrom} />
      )}
    </>
  );
}
