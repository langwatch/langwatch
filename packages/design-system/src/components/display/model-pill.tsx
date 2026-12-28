import { Badge, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

export interface ModelPillProps {
  /** The model as a person reads it. */
  name: string;
  /** The provider's mark, such as `ProviderIcon`; none when the provider is not shown. */
  icon?: ReactNode;
  /** How many more models stand behind this one, shown as "+2". */
  more?: number;
  density?: "compact" | "comfortable";
  /** `attention` for a model that needs the viewer to act, such as one with no known cost. */
  tone?: "neutral" | "attention";
  /** The full text on hover, when the name can be cut. */
  title?: string;
  "data-testid"?: string;
}

/** A model in a list row: its provider's mark and its name in one pill. */
export function ModelPill({
  name,
  icon,
  more = 0,
  density = "compact",
  tone = "neutral",
  title,
  "data-testid": testId,
}: ModelPillProps) {
  const compact = density === "compact";
  return (
    <Badge
      size="sm"
      variant="surface"
      colorPalette={tone === "attention" ? "orange" : "gray"}
      gap={compact ? 1.5 : 2}
      paddingX={compact ? 2 : 2.5}
      fontWeight="medium"
      minWidth={0}
      maxWidth="full"
      title={title}
      data-testid={testId}
    >
      {icon}
      <Text textStyle={compact ? "xs" : "sm"} color="fg.muted" truncate>
        {name}
      </Text>
      {more > 0 && (
        <Text as="span" textStyle="2xs" color="fg.subtle" fontWeight="semibold" flexShrink={0}>
          +{more}
        </Text>
      )}
    </Badge>
  );
}
