/**
 * A dashboard query's `projects` row: the projects it names as removable pills, or what it reads
 * while it names none (dashboards-v2 AC207), with the pill and badge the `sources` row shares.
 */

import { Menu } from "@langwatch/design-system/menu";
import {
  Badge,
  Box,
  Button,
  HStack,
  Text,
  VisuallyHidden,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import { Plus, X } from "lucide-react";
import { useId } from "react";

import { VariableTypeIcon } from "../../../../ui/sections/prompt/variables/variable-type/variable-type-icon.tsx";
import type { QueryProjectsView } from "../../model/query-projects.ts";

/** A query's built-in `projects` row: the projects it reads, as removable pills (AC207). */
export interface QueryProjectsVM {
  readonly view: QueryProjectsView;
  /** Named while the query stores none: what it reads, or why it reads nothing. */
  readonly follows: string;
  /** The names are not read yet, so one still unknown is not one the member can't read. */
  readonly isLoading: boolean;
  /** Why the last project stays; undefined where dropping it leaves the query to its board. */
  readonly keepLastReason: string | undefined;
  readonly onAdd: (projectId: string) => void;
  readonly onRemove: (index: number) => void;
}

export function BuiltInBadge() {
  return (
    <Badge size="sm" colorPalette="gray" flexShrink={0}>
      built-in
    </Badge>
  );
}

/**
 * A removable pill: a label and the button that drops it. With `keepReason` the button stays in
 * the tab order, does nothing, and says why on hover, on focus and to a screen reader.
 */
export function RemovablePill({
  label,
  keepReason,
  onRemove,
}: {
  label: string;
  keepReason?: string | undefined;
  onRemove: () => void;
}) {
  const reasonId = useId();
  const isKept = keepReason !== void 0;
  const button = (
    <Button
      size="2xs"
      variant="ghost"
      minWidth={0}
      height="auto"
      padding={0.5}
      borderRadius="full"
      color="fg.subtle"
      aria-label={`Remove ${label}`}
      {...(isKept
        ? { "aria-disabled": true, "aria-describedby": reasonId }
        : { onClick: onRemove })}
    >
      <X size={11} />
    </Button>
  );
  return (
    <HStack
      as="span"
      gap={1}
      paddingLeft={2.5}
      paddingRight={1}
      borderRadius="full"
      borderWidth="1px"
      borderColor="colorPalette.emphasized"
      background="colorPalette.subtle"
      colorPalette="orange"
      textStyle="monoSm"
    >
      {label}
      {isKept ? (
        <Tooltip content={keepReason} closeOnClick={false}>
          <TriggerAnchor>
            {button}
            <VisuallyHidden id={reasonId}>{keepReason}</VisuallyHidden>
          </TriggerAnchor>
        </Tooltip>
      ) : (
        button
      )}
    </HStack>
  );
}

function AddProjectMenu({
  offered,
  onAdd,
}: {
  offered: QueryProjectsView["offered"];
  onAdd: (projectId: string) => void;
}) {
  return (
    <Menu.Root positioning={{ placement: "bottom-start" }}>
      <Menu.Trigger asChild>
        <Button
          size="2xs"
          variant="ghost"
          borderRadius="full"
          borderWidth="1px"
          borderStyle="dashed"
          borderColor="border"
          color="fg.muted"
          paddingX={2.5}
        >
          <Plus size={11} /> Add project
        </Button>
      </Menu.Trigger>
      <Menu.Content minWidth="176px">
        {offered.map((project) => (
          <Menu.Item
            key={project.id}
            value={project.id}
            textStyle="monoSm"
            onClick={() => onAdd(project.id)}
          >
            {project.name}
          </Menu.Item>
        ))}
      </Menu.Content>
    </Menu.Root>
  );
}

/** `projects = [pills] + Add project`; what the board reads while none is stored (AC207). */
export function QueryProjectsRow({ projects }: { projects: QueryProjectsVM }) {
  const { view, follows, isLoading, keepLastReason, onAdd, onRemove } = projects;
  const isOnlyOne = view.entries.length + view.hiddenAt.length === 1;
  const keepReason = isOnlyOne ? keepLastReason : void 0;
  return (
    <HStack gap={2} align="start" data-testid="query-projects">
      <Box flexShrink={0} paddingTop={1}>
        <VariableTypeIcon type="list[str]" size={14} />
      </Box>
      <Text textStyle="monoSm" color="fg.muted" flexShrink={0} paddingTop={0.5}>
        projects
      </Text>
      <Text color="fg.subtle" fontSize="sm" flexShrink={0}>
        =
      </Text>
      <HStack flex={1} minWidth={0} gap={1.5} wrap="wrap">
        {view.followsBoard && (
          <Text textStyle="caption" color="fg.muted" paddingTop={0.5}>
            {follows}
          </Text>
        )}
        {view.entries.map((entry) => (
          <RemovablePill
            key={entry.id}
            label={entry.name}
            keepReason={keepReason}
            onRemove={() => onRemove(entry.index)}
          />
        ))}
        {isLoading && view.hiddenAt.length > 0 && (
          <Text textStyle="caption" color="fg.muted" paddingTop={0.5}>
            Loading project names…
          </Text>
        )}
        {!isLoading &&
          view.hiddenAt.map((index) => (
            <RemovablePill
              key={`hidden-${index}`}
              label="1 project you can't read"
              keepReason={keepReason}
              onRemove={() => onRemove(index)}
            />
          ))}
        {view.offered.length > 0 && <AddProjectMenu offered={view.offered} onAdd={onAdd} />}
      </HStack>
      <BuiltInBadge />
      <Box width="26px" flexShrink={0} />
    </HStack>
  );
}
