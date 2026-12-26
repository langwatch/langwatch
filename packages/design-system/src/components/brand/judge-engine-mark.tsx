/**
 * The rounded square an evaluator's engine is drawn in: one icon and one colour per engine, the
 * same on the engine picker and the evaluator cards. Decorative; the name goes beside it.
 */
import { Box } from "@chakra-ui/react";
import {
  Bot,
  Brain,
  Code,
  ScanFace,
  Shapes,
  Shield,
  Sigma,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";

const LOOKS = {
  llm_judge: { icon: Brain, palette: "blue" },
  decision: { icon: Zap, palette: "teal" },
  agent: { icon: Bot, palette: "purple" },
  code: { icon: Code, palette: "gray" },
  workflow: { icon: Workflow, palette: "gray" },
  query: { icon: Sigma, palette: "orange" },
  pii: { icon: ScanFace, palette: "pink" },
  topics: { icon: Shapes, palette: "purple" },
  specialised: { icon: Shield, palette: "yellow" },
} as const satisfies Record<string, { icon: LucideIcon; palette: string }>;

export type JudgeEngineMarkKind = keyof typeof LOOKS;

export const JUDGE_ENGINE_MARK_KINDS = Object.keys(LOOKS) as JudgeEngineMarkKind[];

export function JudgeEngineMark({
  kind,
  size = 24,
  dimmed = false,
}: {
  kind: JudgeEngineMarkKind;
  size?: number;
  /** An engine that cannot be picked here. */
  dimmed?: boolean;
}) {
  const { icon: Icon, palette } = LOOKS[kind];
  return (
    <Box
      as="span"
      display="grid"
      placeItems="center"
      width={`${size}px`}
      height={`${size}px`}
      borderRadius="md"
      flexShrink={0}
      opacity={dimmed ? 0.45 : 1}
      bg={`${palette}.muted`}
      color={`${palette}.fg`}
      data-engine={kind}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.55)} />
    </Box>
  );
}
