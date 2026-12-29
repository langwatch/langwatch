/**
 * `/[project]/dashboards/templates`: the templates finder, one ranked grid under "All". A category
 * turns the header into its question and pitch; an agent-type chip shows the templates made for
 * that type, adapted to it. Adding one makes a new project board and drafts its report (AC140).
 */

import { type Trunk, TRUNK_PITCHES, TRUNK_QUESTIONS } from "@langwatch/analytics-catalogue";
import { Box, Heading, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { isAggregateProjectKind } from "@langwatch/project-contract";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useAddTemplate } from "../../behavior/use-add-template.ts";
import { useBoardReader } from "../../behavior/use-board-access.ts";
import { useProjectPick } from "../../behavior/use-new-widget-project.ts";
import { useSavedDashboards } from "../../behavior/use-saved-dashboards.ts";
import { useStoreProject } from "../../behavior/use-store-project.ts";
import { useTemplateLibraryFilters } from "../../behavior/use-template-library-filters.ts";
import { boardFromTemplateId, dashboardsPath } from "../../model/boards.ts";
import type { LibraryTemplate } from "../../model/template-library.ts";
import { TRUNK_ICONS, TRUNK_PALETTES } from "../blocks/catalogue-filters.tsx";
import { isPicked, ProjectPickField } from "../blocks/project-pick-field.tsx";
import { AddTemplateButton, TemplateCard } from "../blocks/template-card.tsx";
import { TemplateGallery } from "../blocks/template-gallery.tsx";
import { DashboardsGate } from "./dashboards-gate.tsx";

/** All templates, or one category: its name, its question and what it is for. */
function FinderHeading({ trunk }: { trunk: Trunk | undefined }) {
  if (!trunk) {
    return (
      <VStack gap={1} textAlign="center">
        <Heading as="h1" textStyle="pageTitleCompact">
          Dashboard templates
        </Heading>
        <Text maxWidth="560px" textStyle="bodySm" color="fg.muted">
          Each template answers one job with a ready-made dashboard you can edit.
        </Text>
      </VStack>
    );
  }
  const Icon = TRUNK_ICONS[trunk];
  return (
    <VStack gap={1} textAlign="center">
      <Text
        as="span"
        display="inline-flex"
        alignItems="center"
        gap={1}
        textStyle="caption"
        fontWeight="semibold"
        colorPalette={TRUNK_PALETTES[trunk]}
        color="colorPalette.fg"
      >
        <Icon size={12} strokeWidth={2.2} aria-hidden />
        {trunk}
      </Text>
      <Heading as="h1" textStyle="pageTitleCompact">
        {TRUNK_QUESTIONS[trunk]}
      </Heading>
      <Text maxWidth="560px" textStyle="bodySm" color="fg.muted">
        {TRUNK_PITCHES[trunk]}
      </Text>
    </VStack>
  );
}

/** Holds the button's place, at its size, until the project's boards are known. */
function AddTemplatePending() {
  return (
    <Skeleton
      data-testid="add-template-pending"
      width="150px"
      height="32px"
      borderRadius="md"
      aria-hidden
    />
  );
}

/** Why no card offers Add here. No role adds one to an aggregate (ADR-177), so it names none. */
function NoAddReason({ projectName }: { projectName: string }) {
  const isAggregate = isAggregateProjectKind(useAnalyticsHost().project()?.kind);
  return (
    <Text maxWidth="560px" textStyle="bodySm" color="fg.muted" textAlign="center">
      {isAggregate
        ? `${projectName} reads traces from other projects and keeps no dashboards of its own. ` +
          "Open one of those projects to add a template."
        : `Your role cannot add templates here: ask an admin of ${projectName} if you need one.`}
    </Text>
  );
}

/**
 * The finder. At the organization level (`/dashboards/templates`) a template is always added
 * anew to the store project, Only me and numbered, so no card reads "Added" (ADR-002).
 */
export function TemplatesLibrary({ atOrganization = false }: { atOrganization?: boolean }) {
  const { filters, setFilters } = useTemplateLibraryFilters();
  const saved = useSavedDashboards();
  const store = useStoreProject({ enabled: atOrganization });
  const fromTemplate = useAddTemplate({
    atOrganization,
    storeProject: store.storeProject,
    existingNames: atOrganization ? store.namesInStore : saved.boards.map(({ name }) => name),
  });
  // The new board belongs to no product there, so the person picks the project its widgets read.
  const pick = useProjectPick({ enabled: atOrganization });
  const reader = useBoardReader();
  // At the organization level a board is made Only me in the store project, so it needs both
  // grants there (ADR-002); with none, nothing makes a board. In a project every copy is then
  // updated (boards.update), so Add asks analytics:update beside analytics:create (AC184).
  const offersAdd = atOrganization
    ? store.storeProject !== void 0 && store.mayShare
    : reader.mayCreate && reader.mayEdit;

  const addedHref = ({ board }: LibraryTemplate) => {
    if (atOrganization) return void 0;
    const dashboardId = boardFromTemplateId({
      templateNames: [board.name, ...(board.formerNames ?? [])],
      boards: saved.boards,
    });
    return dashboardId && dashboardsPath({ projectSlug: saved.projectSlug, dashboardId });
  };
  const cardAction = (template: LibraryTemplate) => {
    const href = addedHref(template);
    // In a project the footer row stays when it holds no button, so cards line up.
    if (!offersAdd && !href) return atOrganization ? null : <Box />;
    // Until the project's boards are known, Add could make a second one.
    if (!atOrganization && saved.isLoading) return <AddTemplatePending />;
    return (
      <AddTemplateButton
        name={template.board.name}
        isCreating={fromTemplate.creatingId === template.board.id}
        addedHref={href}
        inProject={!atOrganization}
        isWaiting={!isPicked(pick)}
        onCreate={() => void fromTemplate.add(template.board, { readsProjectId: pick?.pickedId })}
      />
    );
  };
  const renderCard = (template: LibraryTemplate) => (
    <TemplateCard key={template.board.id} template={template} actions={cardAction(template)} />
  );

  return (
    <VStack
      align="stretch"
      gap={6}
      width="full"
      maxWidth="1440px"
      marginX="auto"
      paddingX={{ base: 4, md: 8 }}
      paddingY={{ base: 5, md: 7 }}
    >
      <VStack gap={2}>
        <FinderHeading trunk={filters.trunk} />
        {!atOrganization && !offersAdd && <NoAddReason projectName={reader.projectName} />}
      </VStack>
      {pick && offersAdd && (
        <HStack justify="center">
          <ProjectPickField pick={pick} />
        </HStack>
      )}
      <TemplateGallery filters={filters} onFiltersChange={setFilters} renderCard={renderCard} />
    </VStack>
  );
}

export default function TemplatesLibraryScreen() {
  return (
    <DashboardsGate>
      <TemplatesLibrary />
    </DashboardsGate>
  );
}
