/**
 * "Add a widget": the ask bar as its search, the finder's chips, and the built widgets as one
 * ranked list tagged by branch under "All", or branch sections under a category. A pick adds
 * the widget and drafts its prompt in Langy (AC141); "I'll build it myself" opens the editor.
 */

import {
  AGENT_KIND_CHIP_LABELS,
  type AgentKind,
  type CatalogueFilters,
  filterCatalogue,
  NO_CATALOGUE_FILTERS,
  pickerPool,
  type PickerQuestion,
  type PickerSection,
  pickerSections,
  pickerWidgets,
  trunkCounts,
  type WidgetQuestion,
  type WidgetQuestionIcon,
} from "@langwatch/analytics-catalogue";
import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import { Dialog } from "@langwatch/design-system/dialog";
import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { langyQuestionAsked } from "@langwatch/langy-contract";
import {
  Activity,
  AlertTriangle,
  Bot,
  Gauge,
  GitCompare,
  HelpCircle,
  type LucideIcon,
  Scale,
  Sparkles,
  TrendingDown,
} from "lucide-react";
import { useRef, useState } from "react";

import type { ProjectPick } from "../../behavior/use-new-widget-project.ts";
import { useLangyAsk } from "../../langy/behavior/use-board-langy.ts";
import {
  type BoardSubject,
  boardQuestion,
  widgetPromptDraft,
} from "../../langy/model/board-langy.ts";
import { AskField } from "../../langy/ui/blocks/ask-field.tsx";
import { LANGY_EDGE } from "../../langy/ui/elements/ask-bar-shell.tsx";
import type { BoardPeriod } from "../../model/board-period.ts";
import {
  AgentKindChips,
  TRUNK_ICONS,
  TRUNK_PALETTES,
  TrunkChips,
} from "../blocks/catalogue-filters.tsx";
import { isPicked, ProjectPickField } from "../blocks/project-pick-field.tsx";

const QUESTION_ICONS: Readonly<Record<WidgetQuestionIcon, LucideIcon>> = {
  activity: Activity,
  trendingDown: TrendingDown,
  alertTriangle: AlertTriangle,
  gitCompare: GitCompare,
  helpCircle: HelpCircle,
  gauge: Gauge,
  scale: Scale,
};

const afterNextPaint = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/** The way past the catalogue, to the editor on a new widget, spelled out in full. */
export const BUILD_IT_MYSELF = "I'll build it myself";

export function BlockPickerDialog({
  board,
  period,
  onAddWidgets,
  onSkip,
  onClose,
  allowBuildYourOwn = true,
  seedsLangyAfterAdd = true,
  startingAgentKind,
  projectPick,
}: {
  /** The board the picker opened on, attached as Langy's context. */
  board: BoardSubject;
  period: BoardPeriod;
  /** Adds the picked question's widget(s), shown at once; resolves false when refused. */
  onAddWidgets: (question: WidgetQuestion) => Promise<boolean>;
  /** Opens the widget editor on a new widget instead; the caller closes the picker with it. */
  onSkip: () => void;
  onClose: () => void;
  /** False on a board that takes no widgets of its own, where there is no editor to go to. */
  allowBuildYourOwn?: boolean;
  /** False when the add opens another board, whose Langy context this board is not. */
  seedsLangyAfterAdd?: boolean;
  /** The agent-type chip picked on open: a coding agents board opens on its coding widgets. */
  startingAgentKind?: AgentKind;
  /** Set where the project the widget reads is picked before it is added. */
  projectPick?: ProjectPick | undefined;
}) {
  const langy = useLangyAsk();
  const analytics = useUiAnalytics();
  // Closed here first: the address that unmounts the picker commits in a transition, which a
  // board busy drawing the picked widget holds back for seconds.
  const [isOpen, setIsOpen] = useState(true);
  const [filters, setFilters] = useState<CatalogueFilters>(
    startingAgentKind
      ? { ...NO_CATALOGUE_FILTERS, agentKind: startingAgentKind }
      : NO_CATALOGUE_FILTERS,
  );
  const searchRef = useRef<HTMLInputElement>(null);

  // The agent type picks the pool; the search and the category narrow it.
  const pool = pickerPool({ agentKind: filters.agentKind });
  const shown = filterCatalogue({ items: pool, filters });
  const typed = filters.search.trim();
  const hasMatches = shown.length > 0;
  const canAdd = isPicked(projectPick);

  const addWidget = async (question: WidgetQuestion) => {
    // Closed at once: the board shows the widget while it is written. A refused write is
    // reported by the host and seeds nothing.
    setIsOpen(false);
    onClose();
    // After the close has painted: starting the write redraws every card on the board.
    await afterNextPaint();
    if (!(await onAddWidgets(question)) || !langy.enabled || !seedsLangyAfterAdd) return;
    for (const widget of pickerWidgets(question.id)) {
      langy.ask(widgetPromptDraft({ widget, board, period }));
    }
  };

  const askLangy = (text: string) => {
    const question = text.trim() === "" ? "Help me build a dashboard" : text;
    langy.ask(boardQuestion({ question, board, period }));
    // A question the member put to Langy; the drafts seeded after an add send nothing.
    analytics.track(langyQuestionAsked({ surface: "add_widget" }));
    // Closed here too, as on an add: the address that closes it can commit late.
    setIsOpen(false);
    onClose();
  };

  return (
    <Dialog.Root
      open={isOpen}
      size="lg"
      initialFocusEl={() => searchRef.current}
      onOpenChange={({ open }) => !open && onClose()}
    >
      {/* Solid, over a dimmed page: the shared see-through surface is unreadable over a board
          in dark mode. Clipped: the footer and the list's scrollbar are square, and would
          paint past the rounded corners. */}
      <Dialog.Content
        maxHeight="76vh"
        maxWidth="800px"
        borderRadius="xl"
        overflow="hidden"
        background="bg.panel"
        backdropFilter="none"
        backdropProps={{ backdropFilter: "blur(2px) brightness(0.45)" }}
      >
        <Dialog.Header borderBottomWidth="1px" paddingX={5} paddingY={3.5}>
          <HStack width="full" gap={2}>
            <Dialog.Title textStyle="cardTitle">Add a widget</Dialog.Title>
            {allowBuildYourOwn && (
              <Button
                size="sm"
                variant="outline"
                marginStart="auto"
                disabled={!canAdd}
                onClick={onSkip}
              >
                {BUILD_IT_MYSELF}
              </Button>
            )}
            <Dialog.CloseTrigger position="static" />
          </HStack>
        </Dialog.Header>
        <VStack gap={3} paddingX={5} paddingY={4} borderBottomWidth="1px">
          {projectPick && <ProjectPickField pick={projectPick} />}
          {/* As wide as the bar on the board, so the modal's field reads as the bar clicked. */}
          <Box width="full" maxWidth="640px">
            <AskField
              inputRef={searchRef}
              value={filters.search}
              onChange={(search) => setFilters({ ...filters, search })}
              onEnter={
                langy.enabled && !hasMatches && typed.length > 0 ? () => askLangy(typed) : void 0
              }
              onAsk={langy.enabled ? () => askLangy(filters.search) : void 0}
            />
          </Box>
          <TrunkChips
            picked={filters.trunk}
            counts={trunkCounts({ items: pool, search: filters.search })}
            onPick={(trunk) => setFilters({ ...filters, trunk })}
          />
          <AgentKindChips
            picked={filters.agentKind}
            countOf={(agentKind) =>
              filterCatalogue({ items: pickerPool({ agentKind }), filters }).length
            }
            onPick={(agentKind) => setFilters({ ...filters, agentKind })}
          />
        </VStack>
        <Dialog.Body overflowY="auto" paddingX={3} paddingY={4}>
          <VStack align="stretch" gap={5}>
            {filters.trunk ? (
              pickerSections({ questions: shown }).map((section) => (
                <WidgetSection
                  key={section.id}
                  section={section}
                  canAdd={canAdd}
                  onChoose={(question) => void addWidget(question)}
                />
              ))
            ) : (
              <RankedWidgets
                questions={shown}
                canAdd={canAdd}
                onChoose={(question) => void addWidget(question)}
              />
            )}
            {!hasMatches && (
              <VStack align="start" gap={2} paddingX={3}>
                <Text textStyle="bodySm" color="fg.muted">
                  {allowBuildYourOwn
                    ? `No widget matches. Press "${BUILD_IT_MYSELF}" to write your own with Langy.`
                    : "No widget matches. Clear the search and filters to see them all."}
                </Text>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setFilters(NO_CATALOGUE_FILTERS)}
                >
                  Clear search and filters
                </Button>
              </VStack>
            )}
          </VStack>
        </Dialog.Body>
        {langy.enabled && (
          // Langy's edge as the top line, and a trace of it through the panel behind the words.
          <Dialog.Footer padding={0} paddingTop="1px" {...LANGY_EDGE}>
            <HStack width="full" gap={3} paddingX={5} paddingY={3} background="bg.panel/85">
              <Text flex={1} minWidth={0} truncate textStyle="bodySm" color="fg.muted">
                Can't find what you're looking for?
              </Text>
              <Button
                size="sm"
                variant="surface"
                colorPalette="purple"
                borderRadius="full"
                flexShrink={0}
                onClick={() => askLangy(filters.search)}
              >
                <Sparkles size={14} aria-hidden />
                Ask Langy
              </Button>
            </HStack>
          </Dialog.Footer>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** A branch's heading: its trunk's icon as the one touch of colour, its name and what it covers. */
function SectionHeading({ section }: { section: PickerSection }) {
  const Icon = TRUNK_ICONS[section.trunk];
  return (
    <HStack gap={2} minWidth={0} paddingX={3} paddingBottom={1}>
      <Box
        as="span"
        display="inline-flex"
        flexShrink={0}
        colorPalette={TRUNK_PALETTES[section.trunk]}
        color="colorPalette.fg"
      >
        <Icon size={13} strokeWidth={2.2} aria-hidden />
      </Box>
      <Text as="h3" flexShrink={0} textStyle="cardTitle" color="fg">
        {section.title}
      </Text>
      <Text minWidth={0} truncate textStyle="caption" color="fg.subtle">
        {section.why}
      </Text>
    </HStack>
  );
}

function WidgetSection({
  section,
  canAdd,
  onChoose,
}: {
  section: PickerSection;
  canAdd: boolean;
  onChoose: (question: PickerQuestion) => void;
}) {
  return (
    <VStack
      as="section"
      aria-label={section.title}
      data-trunk={section.trunk}
      align="stretch"
      gap={0.5}
    >
      <SectionHeading section={section} />
      {section.questions.map((question) => (
        <PickerRow
          key={question.id}
          question={question}
          palette={TRUNK_PALETTES[section.trunk]}
          canAdd={canAdd}
          onChoose={() => onChoose(question)}
        />
      ))}
    </VStack>
  );
}

/** "All": one list, most asked-about first, each row tagged with its branch. */
function RankedWidgets({
  questions,
  canAdd,
  onChoose,
}: {
  questions: readonly PickerQuestion[];
  canAdd: boolean;
  onChoose: (question: PickerQuestion) => void;
}) {
  return (
    <VStack as="section" aria-label="All widgets" align="stretch" gap={0.5}>
      {questions.map((question) => (
        <PickerRow
          key={question.id}
          question={question}
          palette={TRUNK_PALETTES[question.trunk]}
          showsBranch
          canAdd={canAdd}
          onChoose={() => onChoose(question)}
        />
      ))}
    </VStack>
  );
}

/** The row's branch, small and in its trunk's colour, where no section heading names it. */
function BranchTag({ question }: { question: PickerQuestion }) {
  return (
    <Text
      as="span"
      data-branch-tag
      flexShrink={0}
      paddingX={1.5}
      borderRadius="sm"
      textStyle="caption"
      colorPalette={TRUNK_PALETTES[question.trunk]}
      background="colorPalette.subtle"
      color="colorPalette.fg"
    >
      {question.branch.title}
    </Text>
  );
}

/** A row: the question that adds the widget, what it shows, and the agent types it is made for. */
function PickerRow({
  question,
  palette,
  showsBranch = false,
  canAdd,
  onChoose,
}: {
  question: PickerQuestion;
  /** The trunk's design-system palette, tinting the icon. */
  palette: string;
  /** Tags the row with its branch, in a list with no branch headings. */
  showsBranch?: boolean;
  /** False until the project it reads is picked, on a dashboard with none. */
  canAdd: boolean;
  onChoose: () => void;
}) {
  const Icon = QUESTION_ICONS[question.icon];
  return (
    <Button
      variant="plain"
      height="auto"
      width="full"
      justifyContent="flex-start"
      gap={3}
      paddingX={3}
      paddingY={2.5}
      borderRadius="lg"
      fontWeight="normal"
      data-widget={question.id}
      disabled={!canAdd}
      _hover={{ background: "bg.muted" }}
      onClick={onChoose}
    >
      <Box
        display="flex"
        alignItems="center"
        justifyContent="center"
        boxSize={7}
        borderRadius="md"
        colorPalette={palette}
        background="colorPalette.subtle"
        color="colorPalette.fg"
        flexShrink={0}
      >
        <Icon size={14} strokeWidth={2.1} aria-hidden />
      </Box>
      <VStack align="stretch" gap={0} minWidth={0} flex={1} textAlign="start">
        <HStack gap={2} minWidth={0}>
          <Text textStyle="label" color="fg" truncate>
            {question.question}
          </Text>
          {showsBranch && <BranchTag question={question} />}
        </HStack>
        <Text textStyle="caption" lineHeight="18px" color="fg.muted" truncate>
          {question.why}
        </Text>
      </VStack>
      {question.madeFor.length > 0 && (
        <HStack flexShrink={0} gap={1} textStyle="caption" color="fg.muted">
          <Bot size={12} aria-hidden />
          {question.madeFor.map((kind) => AGENT_KIND_CHIP_LABELS[kind]).join(", ")}
        </HStack>
      )}
    </Button>
  );
}
