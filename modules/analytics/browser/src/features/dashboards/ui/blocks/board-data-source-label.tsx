/**
 * Whose data a board shows: "Data from <source>" as text, or to a member who may edit the board
 * the Data from picker, by product under the switcher's icons (ADR-003, decision 5).
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { DashboardDataFrom } from "@langwatch/dashboard-contract";
import { Popover } from "@langwatch/design-system/popover";
import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { SearchInput } from "@langwatch/design-system/search-input";
import {
  Boxes,
  Building2,
  Check,
  ChevronDown,
  Layers,
  type LucideIcon,
  UserRound,
  Waypoints,
} from "lucide-react";
import { useState } from "react";

import type {
  DataFromChoice,
  DataFromGroup,
  DataFromGroupSource,
} from "../../model/board-data-from.ts";

/** Each product as the product switcher draws it; all of my data as layers of them. */
const SOURCE_ICONS: Readonly<Record<DataFromGroupSource, LucideIcon>> = {
  all: Layers,
  me: UserRound,
  "llm-ops": Boxes,
  gateway: Waypoints,
  governance: Building2,
};

/** Where a source comes from, for its icon. */
function sourceOf(dataFrom: DashboardDataFrom | undefined): DataFromGroupSource {
  switch (dataFrom?.kind) {
    case "all":
      return "all";
    case "coding-agents":
      return "me";
    case "gateway":
    case "governance":
      return dataFrom.kind;
    default:
      return "llm-ops";
  }
}

/** "Data from <source>", the source the board reads now, as text. */
export function BoardDataSourceLabel({ name }: { name: string }) {
  return (
    <HStack
      gap={1.5}
      maxWidth="full"
      paddingX={1}
      textStyle="bodySm"
      aria-label={`Data from ${name}`}
    >
      <Text color="fg.muted" flexShrink={0}>
        Data from
      </Text>
      <Text fontWeight="medium" truncate maxWidth="180px">
        {name}
      </Text>
    </HStack>
  );
}

function GroupHeading({ group }: { group: DataFromGroup }) {
  const Icon = SOURCE_ICONS[group.source];
  if (group.label === void 0) return null;
  return (
    <HStack gap={1.5} height={6} paddingX={2} color="fg.subtle" textStyle="caption">
      <Icon size={12} aria-hidden />
      <Text as="span">{group.label}</Text>
      {group.count && (
        <Text as="span" marginLeft="auto">
          {group.count}
        </Text>
      )}
    </HStack>
  );
}

function ChoiceRow({
  choice,
  source,
  isCurrent,
  onPick,
}: {
  choice: DataFromChoice;
  source: DataFromGroupSource;
  isCurrent: boolean;
  onPick: () => void;
}) {
  const Icon = SOURCE_ICONS[source];
  return (
    <Button
      variant="ghost"
      size="sm"
      height="auto"
      minHeight="30px"
      paddingX={2}
      paddingY={1.5}
      gap={2.5}
      justifyContent="flex-start"
      alignItems="flex-start"
      textAlign="start"
      fontWeight="normal"
      whiteSpace="normal"
      background={isCurrent ? "orange.subtle" : void 0}
      aria-pressed={isCurrent}
      aria-label={choice.title}
      onClick={onPick}
    >
      <Box as="span" color="fg.muted" marginTop={0.5}>
        <Icon size={14} aria-hidden />
      </Box>
      <VStack as="span" align="start" gap={0} flex={1} minWidth={0}>
        <Text as="span" textStyle="bodySm" fontWeight="medium">
          {choice.title}
        </Text>
        {choice.note && (
          <Text as="span" textStyle="caption" color="fg.subtle">
            {choice.note}
          </Text>
        )}
      </VStack>
      {isCurrent && (
        <Box as="span" color="orange.fg" alignSelf="center">
          <Check size={12} aria-hidden />
        </Box>
      )}
    </Button>
  );
}

/**
 * The Data from picker: a search over the sources the member may pick, each product's group
 * under its icon, the source the board reads ticked. A pick closes it; the board changes once
 * the server has stored the change.
 */
export function BoardDataFromPicker({
  label,
  current,
  currentKey,
  groupsFor,
  isOpen,
  isSaving,
  onOpenChange,
  onPick,
}: {
  label: string;
  /** The source the board reads, for the trigger's icon. */
  current: DashboardDataFrom | undefined;
  currentKey: string | undefined;
  /** The groups the picker lists for a search; empty until the sources answer. */
  groupsFor: (search: string) => readonly DataFromGroup[];
  isOpen: boolean;
  isSaving: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onPick: (dataFrom: DashboardDataFrom) => void;
}) {
  const [search, setSearch] = useState("");
  const TriggerIcon = SOURCE_ICONS[sourceOf(current)];
  const groups = groupsFor(search);
  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={({ open }) => {
        if (!open) setSearch("");
        onOpenChange(open);
      }}
      positioning={{ placement: "bottom-end" }}
    >
      <Popover.Trigger asChild>
        <Button
          variant="outline"
          size="sm"
          height={7}
          maxWidth="full"
          paddingX={2}
          gap={1.5}
          borderRadius="md"
          textStyle="bodySm"
          fontWeight="normal"
          _icon={{ flexShrink: 0 }}
          loading={isSaving}
          aria-label={`Data from ${label}`}
        >
          <TriggerIcon size={12} aria-hidden />
          <Text color="fg.muted">Data from</Text>
          <Text fontWeight="medium" truncate maxWidth="180px">
            {label}
          </Text>
          <ChevronDown size={12} aria-hidden />
        </Button>
      </Popover.Trigger>
      <Popover.Content width="380px" maxWidth="calc(100vw - 32px)">
        <Box padding={2} borderBottomWidth="1px" borderColor="border.muted">
          <SearchInput
            size="sm"
            value={search}
            placeholder="Search projects and products"
            aria-label="Search projects and products"
            onChange={(event) => setSearch(event.target.value)}
          />
        </Box>
        {/* A fieldset for its group semantics alone: the native border and inset are reset. */}
        <VStack
          as="fieldset"
          align="stretch"
          gap={0}
          margin={0}
          padding={1}
          borderWidth={0}
          minWidth={0}
          maxHeight="min(600px, 70vh)"
          overflowY="auto"
          aria-label="Data from"
        >
          {groups.map((group) => (
            <VStack
              key={group.source}
              align="stretch"
              gap={0}
              _notFirst={{ borderTopWidth: "1px", borderColor: "border.muted", marginTop: 0.5 }}
            >
              <GroupHeading group={group} />
              {group.choices.map((choice) => (
                <ChoiceRow
                  key={choice.key}
                  choice={choice}
                  source={group.source}
                  isCurrent={choice.key === currentKey}
                  onPick={() => onPick(choice.dataFrom)}
                />
              ))}
              {group.more && (
                <Text textStyle="caption" color="fg.subtle" paddingY={1} paddingLeft={8}>
                  {group.more}
                </Text>
              )}
            </VStack>
          ))}
          {groups.length === 0 && search.trim() !== "" && (
            <Text textStyle="bodySm" color="fg.muted" paddingX={2} paddingY={3}>
              No project or product you can read matches “{search.trim()}”.
            </Text>
          )}
        </VStack>
      </Popover.Content>
    </Popover.Root>
  );
}
