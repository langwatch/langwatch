import { LLMIcon } from "@langwatch/design-system/icons";
import { Button, Skeleton, Text } from "@langwatch/design-system/primitives";
import { Plus } from "lucide-react";
import React from "react";

import { PulsingDot } from "./pulsing-dot.tsx";
import { ResultsViewReminder } from "./results-view-control.tsx";
import { SuperHeader } from "./super-header.tsx";

type TargetSuperHeaderProps = {
  colSpan: number;
  onAddClick?: () => void;
  showWarning?: boolean;
  isLoading?: boolean;
};

/**
 * Super header for the targets (prompts/agents) columns section.
 * Memoized to prevent unnecessary re-renders on scroll.
 */
export const TargetSuperHeader = React.memo(function TargetSuperHeader({
  colSpan,
  onAddClick,
  showWarning,
  isLoading,
}: TargetSuperHeaderProps) {
  return (
    <SuperHeader colSpan={colSpan} colorPalette="green" icon={<LLMIcon />}>
      {isLoading ? (
        <>
          <Text textStyle="cardTitle" color="fg">
            Prompts or Agents
          </Text>
          <Skeleton height="20px" width="150px" />
        </>
      ) : (
        <Text textStyle="cardTitle" color="fg">
          Prompts or Agents
        </Text>
      )}
      {!isLoading && onAddClick && (
        <Button
          size="xs"
          variant="ghost"
          data-testid="experiment-target-add"
          onClick={onAddClick}
          color="fg.muted"
          _hover={{ color: "fg" }}
        >
          <Plus size={12} />
          Add
          {showWarning && <PulsingDot />}
        </Button>
      )}
      {!isLoading && <ResultsViewReminder />}
    </SuperHeader>
  );
});
