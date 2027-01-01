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
 * `/:project/online-evaluations/templates`: how a new online evaluation starts. Say what to build
 * and Langy proposes it, or start from the project's own evaluators or a template. A category or
 * a search shows only its list. Behind release_online_evaluations_editor.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { ArrowRight, ChevronRight } from "lucide-react";
import { useState } from "react";

import {
  useEvaluatorTemplates,
  useProposeEvaluation,
  useSavedEvaluators,
} from "../../behavior/use-evaluator-templates.ts";
import { heldDescriptionOf } from "../../model/evaluation-proposal-handoff.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  gallerySectionOf,
  gallerySectionsOf,
  savedEvaluatorEditorHrefOf,
  savedEvaluatorsShownOf,
  templateEditorHrefOf,
  templatesShownOf,
  type GallerySection,
  type SavedEvaluatorEntry,
  type TemplateSection,
} from "../../model/online-evaluation-templates.ts";
import { SavedEvaluatorCard } from "../blocks/saved-evaluator-card.tsx";
import { TemplateCard } from "../blocks/template-card.tsx";
import { TemplateSectionRail } from "../blocks/template-section-rail.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { DescribeEvaluation } from "./describe-evaluation.tsx";

/** How many of the project's evaluators the start page shows over the templates. */
const OWN_ON_START = 4;

function GalleryHeader({ listHref }: { listHref: string }) {
  return (
    <PageLayout.Header
      actions={
        <PageLayout.HeaderButton asChild data-testid="templates-build-own">
          <MonitorLink href={`${listHref}/new`}>
            Build your own <ArrowRight size={14} aria-hidden />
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
    </PageLayout.Header>
  );
}

/** What the grid is showing, over it: a section's name, or the search, and how many it found. */
function ShownHeading({
  search,
  count,
  section,
  label,
}: {
  search: string;
  count: number;
  section: TemplateSection;
  label: string;
}) {
  const noun = count === 1 ? "template" : "templates";
  if (search.trim().length > 0) {
    return (
      <Text textStyle="md" fontWeight="semibold" data-testid="template-search-heading">
        {count} {noun} for “{search.trim()}”
      </Text>
    );
  }
  if (section === "all") {
    return (
      <Text textStyle="md" fontWeight="semibold">
        Or choose a template
      </Text>
    );
  }
  return (
    <HStack gap={2} alignItems="baseline">
      <Text textStyle="md" fontWeight="semibold">
        {label}
      </Text>
      <Text textStyle="sm" color="fg.muted">
        {count} {noun}
      </Text>
    </HStack>
  );
}

function TemplateGrid({
  templates,
  listHref,
  search,
  showsAudience,
}: {
  templates: readonly EvaluatorTemplate[];
  listHref: string;
  search: string;
  showsAudience: boolean;
}) {
  if (templates.length === 0) {
    return (
      <VStack align="start" gap={3} paddingY={2} data-testid="templates-none">
        <Text textStyle="sm" color="fg.muted">
          No template matches.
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
    <CardGrid columns={2} data-testid="template-grid">
      {templates.map((template) => (
        <TemplateCard
          key={template.id}
          template={template}
          href={templateEditorHrefOf({ listHref, templateId: template.id })}
          search={search}
          showsAudience={showsAudience}
        />
      ))}
    </CardGrid>
  );
}

/** The section picked, or every template the search finds. */
function TemplatePanel({
  templates,
  section,
  sectionLabel,
  search,
  listHref,
}: {
  templates: ReturnType<typeof useEvaluatorTemplates>;
  section: TemplateSection;
  sectionLabel: string;
  search: string;
  listHref: string;
}) {
  const shown = templatesShownOf({ templates: templates.data ?? [], section, search });
  if (!templates.data) {
    if (!templates.isError) return <Skeleton height="160px" data-testid="templates-loading" />;
    return <HandledErrorAlert error={templates.error} onRetry={() => void templates.refetch()} />;
  }
  return (
    <VStack align="stretch" gap={3}>
      <ShownHeading search={search} count={shown.length} section={section} label={sectionLabel} />
      <TemplateGrid
        templates={shown}
        listHref={listHref}
        search={search}
        showsAudience={section === "all" || search.trim().length > 0}
      />
    </VStack>
  );
}

function SavedEvaluatorGrid({
  entries,
  listHref,
}: {
  entries: readonly SavedEvaluatorEntry[];
  listHref: string;
}) {
  return (
    <CardGrid columns={2} data-testid="saved-evaluator-grid">
      {entries.map((entry) => (
        <SavedEvaluatorCard
          key={entry.id}
          entry={entry}
          href={savedEvaluatorEditorHrefOf({ listHref, evaluatorId: entry.id })}
        />
      ))}
    </CardGrid>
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
    <VStack align="stretch" gap={3} data-testid="saved-evaluators">
      <Text textStyle="md" fontWeight="semibold">
        Your evaluators
      </Text>
      {saved.isError && !saved.entries && (
        <HandledErrorAlert error={saved.error} onRetry={saved.refetch} />
      )}
      {!saved.isError && !saved.entries && (
        <Skeleton height="160px" data-testid="saved-evaluators-loading" />
      )}
      {saved.entries && shown.length === 0 && (
        <Text textStyle="sm" color="fg.muted" data-testid="saved-evaluators-none">
          No evaluator matches.
        </Text>
      )}
      {shown.length > 0 && <SavedEvaluatorGrid entries={shown} listHref={listHref} />}
    </VStack>
  );
}

/** The project's most used evaluators on the start page, and the way to the rest. */
function OwnOnStart({
  entries,
  listHref,
  onAll,
}: {
  entries: readonly SavedEvaluatorEntry[];
  listHref: string;
  onAll: () => void;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="start-own-evaluators">
      <HStack justify="space-between">
        <Text textStyle="md" fontWeight="semibold">
          Your evaluators
        </Text>
        {entries.length > OWN_ON_START && (
          <Button size="xs" variant="ghost" onClick={onAll} data-testid="start-own-all">
            See all {entries.length} <ArrowRight size={14} aria-hidden />
          </Button>
        )}
      </HStack>
      <SavedEvaluatorGrid entries={entries.slice(0, OWN_ON_START)} listHref={listHref} />
    </VStack>
  );
}

/** The rail and what it picks; All templates with no search is the start page. */
function Gallery({ projectId, listHref }: { projectId: string; listHref: string }) {
  const host = useMonitorHost();
  const templates = useEvaluatorTemplates({ projectId });
  const saved = useSavedEvaluators({ projectId });
  const propose = useProposeEvaluation();
  const { use, draft } = host.route().query;
  const [picked, setPicked] = useState<GallerySection>(() => gallerySectionOf(use));
  const [search, setSearch] = useState("");
  const [text, setText] = useState(() =>
    draft ? heldDescriptionOf({ id: draft, projectId }) : "",
  );

  const own = saved.entries ?? [];
  const section = picked === "evaluators" && saved.entries?.length === 0 ? "all" : picked;
  const isStart = section === "all" && search.trim().length === 0;
  // The project's own come over the templates, so the templates wait rather than move down.
  const isWaiting = isStart && !saved.entries && !saved.isError;
  const entries = gallerySectionsOf({
    templates: { items: templates.data, isError: templates.isError },
    evaluators: { items: saved.entries, isError: saved.isError },
  });
  const searchLabel = section === "evaluators" ? "Search your evaluators" : "Search all templates";
  const pick = (next: GallerySection) => {
    setPicked(next);
    setSearch("");
  };

  return (
    <Flex flex={1} minHeight={0} width="full" direction={{ base: "column", md: "row" }}>
      <TemplateSectionRail
        base={`${listHref}/templates`}
        entries={entries}
        section={section}
        onPick={pick}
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
        gap={6}
        flex={1}
        minWidth={0}
        overflowY="auto"
        background="bg.surface"
        paddingX={{ base: 4, md: 7 }}
        paddingY={5}
      >
        {isStart && (
          <DescribeEvaluation
            projectId={projectId}
            listHref={listHref}
            text={text}
            onText={setText}
            propose={propose}
          />
        )}
        {isStart && own.length > 0 && (
          <OwnOnStart entries={own} listHref={listHref} onAll={() => pick("evaluators")} />
        )}
        {section === "evaluators" && (
          <SavedEvaluatorPanel saved={saved} search={search} listHref={listHref} />
        )}
        {section !== "evaluators" && isWaiting && (
          <Skeleton height="160px" data-testid="templates-loading" />
        )}
        {section !== "evaluators" && !isWaiting && (
          <TemplatePanel
            templates={templates}
            section={section}
            search={search}
            listHref={listHref}
            sectionLabel={entries.find((entry) => entry.section === section)?.label ?? ""}
          />
        )}
      </VStack>
    </Flex>
  );
}

export default function OnlineEvaluationTemplatesScreen() {
  const { projectId, projectSlug } = useMonitorHost().scope();
  if (!projectId || !projectSlug) return null;
  const listHref = `/${projectSlug}/online-evaluations`;
  return (
    <>
      <GalleryHeader listHref={listHref} />
      <Gallery key={projectId} projectId={projectId} listHref={listHref} />
    </>
  );
}
