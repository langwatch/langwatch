import { EqualsIcon, LLMIcon, WeaviateIcon } from "@langwatch/design-system/icons";
import { Box, type BoxProps } from "@langwatch/design-system/primitives";
import type { ComponentType, SourceType } from "@langwatch/workflow-contract";
import {
  BookOpen,
  Bot,
  Box as BoxIcon,
  Check,
  Code,
  Database,
  Flag,
  GitBranch,
  Globe,
  House,
  Shield,
} from "lucide-react";

const sizeMap = {
  xs: "16px",
  sm: "20px",
  md: "24px",
  lg: "28px",
  xl: "32px",
};

const fontSizeMap = {
  xs: "12px",
  sm: "13px",
  md: "16px",
  lg: "18px",
  xl: "20px",
};

/** A node-kind tile: a filled square in the palette's emphasized shade with a white glyph. */
export function ColorfulBlockIcon({
  colorPalette,
  size,
  icon,
  ...props
}: {
  colorPalette: StudioPalette;
  size: "xs" | "sm" | "md" | "lg" | "xl";
  icon: React.ReactNode;
} & BoxProps) {
  const paddingMap = {
    xs: "2px",
    sm: "3px",
    md: "3px",
    lg: "4px",
    xl: "4px",
  };

  return (
    <Box
      colorPalette={colorPalette}
      backgroundColor="colorPalette.emphasized"
      borderRadius="4px"
      fontSize={fontSizeMap[size]}
      display="flex"
      alignItems="center"
      justifyContent="center"
      color="white"
      _icon={{
        padding: paddingMap[size],
        minWidth: sizeMap[size],
        minHeight: sizeMap[size],
        maxWidth: sizeMap[size],
        maxHeight: sizeMap[size],
      }}
      {...props}
    >
      {icon}
    </Box>
  );
}

export function WorkflowIcon({
  icon,
  size,
  ...props
}: {
  icon: React.ReactNode;
  size: "xs" | "md" | "lg";
} & BoxProps) {
  return (
    <Box
      backgroundColor="bg.subtle"
      backgroundImage="radial-gradient(circle at 4px 4px, var(--chakra-colors-border) 1px, transparent 1px)"
      backgroundSize="6px 6px"
      borderRadius="4px"
      border="1px solid"
      borderColor="border"
      width={sizeMap[size]}
      minWidth={sizeMap[size]}
      height={sizeMap[size]}
      minHeight={sizeMap[size]}
      display="flex"
      alignItems="center"
      justifyContent="center"
      color="fg"
      fontSize={fontSizeMap[size]}
      {...props}
    >
      {icon}
    </Box>
  );
}

export type StudioPalette =
  | "blue"
  | "purple"
  | "cyan"
  | "orange"
  | "pink"
  | "green"
  | "teal"
  | "yellow"
  | "gray";

/** The one map of node kind to icon and palette; studio surfaces read it via ComponentIcon. */
const STUDIO_NODE_KINDS: Record<
  ComponentType,
  { icon: React.ComponentType; palette: StudioPalette }
> = {
  signature: { icon: LLMIcon, palette: "green" },
  entry: { icon: House, palette: "blue" },
  code: { icon: Code, palette: "cyan" },
  http: { icon: Globe, palette: "orange" },
  agent: { icon: Bot, palette: "purple" },
  retriever: { icon: BookOpen, palette: "purple" },
  prompting_technique: { icon: BoxIcon, palette: "teal" },
  evaluator: { icon: Check, palette: "green" },
  end: { icon: Flag, palette: "orange" },
  custom: { icon: BoxIcon, palette: "gray" },
  if_else: { icon: GitBranch, palette: "yellow" },
};

const CLASS_ICONS: Record<string, React.ReactNode> = {
  ExactMatchEvaluator: <EqualsIcon />,
  "azure/prompt_injection": <Shield />,
  "openai/moderation": <Shield />,
  WeaviateRM: <WeaviateIcon />,
};

export const ComponentIcon = ({
  type,
  cls,
  size,
  behave_as,
}: {
  type: ComponentType;
  cls?: string;
  size: "xs" | "md" | "lg";
  behave_as?: "evaluator";
}) => {
  const kind = STUDIO_NODE_KINDS[type];
  const Icon = kind.icon;
  const icon = CLASS_ICONS[cls ?? ""] ?? <Icon />;

  if (behave_as === "evaluator") {
    return (
      <ColorfulBlockIcon
        colorPalette="green"
        backgroundColor="green.solid"
        size={size}
        icon={icon}
      />
    );
  }
  return <ColorfulBlockIcon colorPalette={kind.palette} size={size} icon={icon} />;
};

export function renderSourceTypeIcon(type: SourceType): React.ReactNode {
  if (type === "dataset") {
    return <ColorfulBlockIcon colorPalette="blue" size="xs" icon={<Database />} />;
  }
  if (type === "signature") {
    return <ColorfulBlockIcon colorPalette="green" size="xs" icon={<LLMIcon />} />;
  }
  return <ComponentIcon type={type} size="xs" />;
}
