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
import {
  SectionNavigationRail,
  type SectionNavigationLink,
} from "@langwatch/design-system/section-navigation-frame";
import { HandledErrorAlert } from "@langwatch/error-views";
/**
 * `/:project/online-evaluations/templates`: New online evaluation's Templates tab. The rail picks
 * a use case or Security, the search looks across all of them, a name opens the template in the
 * editor and the ticked ones turn on at once. Behind release_online_evaluations_editor. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { ChevronRight, Zap } from "lucide-react";
import { useState } from "react";

import {
  useEvaluatorTemplates,
  useTurnOnTemplates,
  type TurnOnState,
} from "../../behavior/use-evaluator-templates.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  gallerySectionOf,
  gallerySectionsOf,
  templateEditorHrefOf,
  templatesShownOf,
  type GallerySection,
  type GallerySectionEntry,
} from "../../model/online-evaluation-templates.ts";
import { TemplateCard } from "../blocks/template-card.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";

/** The header: where this page is, and the Templates and Build your own tabs. */
function GalleryHeader({ listHref }: { listHref: string }) {
  const host = useMonitorHost();
  const templatesHref = `${listHref}/templates`;
  return (
    <PageLayout.Header>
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
      <PageLayout.Tabs
        label="Ways to start"
        tabs={[
          { label: "Templates", href: templatesHref, testId: "new-tab-templates" },
          { label: "Build your own", href: `${listHref}/new`, testId: "new-tab-build" },
        ]}
        activeHref={templatesHref}
        onNavigate={(href) => host.navigate(href)}
      />
    </PageLayout.Header>
  );
}

function sectionHrefOf({ base, section }: { base: string; section: GallerySection }): string {
  return section === "all" ? base : `${base}?use=${section}`;
}

/** The rail: All templates, the use cases under "Your use case", then Security. */
function GalleryRail({
  base,
  entries,
  section,
  onPick,
}: {
  base: string;
  entries: readonly GallerySectionEntry[];
  section: GallerySection;
  onPick: (section: GallerySection) => void;
}) {
  const linkOf = (entry: GallerySectionEntry): SectionNavigationLink => ({
    label: entry.label,
    href: sectionHrefOf({ base, section: entry.section }),
    badge: entry.count,
    testId: `template-section-${entry.section}`,
  });
  const all = entries.filter((entry) => entry.section === "all");
  const security = entries.filter((entry) => entry.section === "security");
  const useCases = entries.filter((entry) => !["all", "security"].includes(entry.section));
  const bySectionHref = new Map(
    entries.map((entry) => [sectionHrefOf({ base, section: entry.section }), entry.section]),
  );
  return (
    <SectionNavigationRail
      label="Templates"
      showTitle={false}
      links={all.map(linkOf)}
      groups={[
        { label: "Your use case", links: useCases.map(linkOf) },
        { links: security.map(linkOf) },
      ]}
      activeHref={sectionHrefOf({ base, section })}
      onNavigate={(href) => onPick(bySectionHref.get(href) ?? "all")}
    />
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
  if (search.trim().length === 0) {
    return (
      <Text textStyle="md" fontWeight="medium">
        {sectionLabel}
      </Text>
    );
  }
  const noun = count === 1 ? "template" : "templates";
  return (
    <HStack gap={2} alignItems="baseline" data-testid="template-search-heading">
      <Text textStyle="md" fontWeight="medium">
        {count} {noun} for “{search.trim()}”
      </Text>
      <Text textStyle="xs" color="fg.muted">
        across all use cases
      </Text>
    </HStack>
  );
}

/** The foot of the page, kept left of the Langy launcher: the count, Turn on and the defaults. */
function TurnOnStrip({
  count,
  state,
  onTurnOn,
}: {
  count: number;
  state: TurnOnState;
  onTurnOn: () => void;
}) {
  return (
    <VStack
      align="stretch"
      gap={2}
      borderTopWidth="1px"
      borderColor="border"
      bg="bg.panel"
      paddingX={4}
      paddingY={3}
    >
      {state.status === "failed" && <HandledErrorAlert error={state.error} />}
      <HStack gap={4} flexWrap="wrap">
        <Text textStyle="sm" fontWeight="medium" data-testid="templates-selected">
          {count} selected
        </Text>
        <Button
          size="sm"
          colorPalette="orange"
          disabled={count === 0}
          loading={state.status === "turning_on"}
          onClick={onTurnOn}
          data-testid="templates-turn-on"
        >
          <Zap size={14} /> Turn on
        </Button>
        <Text textStyle="sm" color="fg.muted">
          Defaults: every match, 1 USD daily cap each
        </Text>
      </HStack>
    </VStack>
  );
}

function TemplateGrid({
  templates,
  listHref,
  ticked,
  onTick,
  isSearch,
}: {
  templates: readonly EvaluatorTemplate[];
  listHref: string;
  ticked: ReadonlySet<string>;
  onTick: (id: string, isTicked: boolean) => void;
  isSearch: boolean;
}) {
  if (templates.length === 0) {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="templates-none">
        No template matches. Build your own to judge exactly what you need.
      </Text>
    );
  }
  return (
    <CardGrid columns={3} data-testid="template-grid">
      {templates.map((template) => (
        <TemplateCard
          key={template.id}
          template={template}
          href={templateEditorHrefOf({ listHref, templateId: template.id })}
          isTicked={ticked.has(template.id)}
          onTickedChange={(isTicked) => onTick(template.id, isTicked)}
          showSections={isSearch}
        />
      ))}
    </CardGrid>
  );
}

function TemplateGallery({ projectId, projectSlug }: { projectId: string; projectSlug: string }) {
  const host = useMonitorHost();
  const listHref = `/${projectSlug}/online-evaluations`;
  const base = `${listHref}/templates`;
  const templates = useEvaluatorTemplates({ projectId });
  const turnOn = useTurnOnTemplates({ projectId, projectSlug });
  const [section, setSection] = useState<GallerySection>(() =>
    gallerySectionOf(host.route().query.use),
  );
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());

  const all = templates.data ?? [];
  const entries = gallerySectionsOf(all);
  const shown = templatesShownOf({ templates: all, section, search });
  const sectionLabel = entries.find((entry) => entry.section === section)?.label ?? "";
  const onTick = (id: string, isTicked: boolean) => {
    const next = new Set(ticked);
    if (isTicked) next.add(id);
    else next.delete(id);
    setTicked(next);
  };

  return (
    <Flex direction="column" flex={1} minHeight={0} width="full">
      <Flex flex={1} minHeight={0} direction={{ base: "column", md: "row" }}>
        <GalleryRail base={base} entries={entries} section={section} onPick={setSection} />
        <VStack align="stretch" gap={4} flex={1} minWidth={0} overflowY="auto" padding={4}>
          <SearchInput
            size="sm"
            maxWidth="420px"
            placeholder="Search all templates"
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
            <>
              <ShownHeading search={search} count={shown.length} sectionLabel={sectionLabel} />
              <TemplateGrid
                templates={shown}
                listHref={listHref}
                ticked={ticked}
                onTick={onTick}
                isSearch={search.trim().length > 0}
              />
            </>
          )}
        </VStack>
      </Flex>
      <TurnOnStrip
        count={ticked.size}
        state={turnOn.state}
        onTurnOn={() => void turnOn.turnOn(all.filter((template) => ticked.has(template.id)))}
      />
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
