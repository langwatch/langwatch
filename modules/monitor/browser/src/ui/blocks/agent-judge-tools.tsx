/**
 * What an agent judge may look up before it judges: its tools, and what opening links risks.
 * @see modules/monitor/specs/online-evaluation-editor-agent-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Alert, Box, Text, VStack } from "@langwatch/design-system/primitives";
import { AGENT_JUDGE_TOOLS, type AgentJudgeTool } from "@langwatch/evaluator-contract";
import { AGENT_TOOL_LABELS } from "@langwatch/monitor-contract/draft";

import { EditorRow } from "../elements/editor-row.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";

const TOOL_NOTES: Readonly<Record<AgentJudgeTool, string>> = {
  spans: "Spans of the trace and of its conversation",
  lwql: "LWQL on this project's data",
  links: "Only addresses the judged text holds",
};

const LETHAL_TRIFECTA_HREF = "https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/";

function LinksWarning() {
  return (
    <Alert.Root status="warning" size="sm" data-testid="agent-links-warning">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>
          This judge reads private data and untrusted text. With internet access a trace could make
          it send data away.{" "}
          <MonitorLink
            href={LETHAL_TRIFECTA_HREF}
            target="_blank"
            rel="noopener noreferrer"
            color="fg.link"
          >
            Lethal trifecta
          </MonitorLink>
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

export function AgentJudgeTools({
  tools,
  onChange,
}: {
  tools: readonly AgentJudgeTool[];
  onChange: (tools: readonly AgentJudgeTool[]) => void;
}) {
  const toggle = (tool: AgentJudgeTool) =>
    onChange(
      AGENT_JUDGE_TOOLS.filter((one) =>
        one === tool ? !tools.includes(one) : tools.includes(one),
      ),
    );
  return (
    <VStack align="stretch" gap={2}>
      <EditorRow label="Tools">
        <VStack
          as="fieldset"
          align="stretch"
          gap={1.5}
          flex="1"
          border="none"
          padding={0}
          margin={0}
          minWidth={0}
          aria-label="Tools"
          data-testid="agent-tools"
        >
          {AGENT_JUDGE_TOOLS.map((tool) => (
            <Checkbox
              key={tool}
              size="sm"
              checked={tools.includes(tool)}
              onCheckedChange={() => toggle(tool)}
              data-testid={`agent-tool-${tool}`}
            >
              <Box>
                {AGENT_TOOL_LABELS[tool]}
                <Text textStyle="xs" color="fg.muted">
                  {TOOL_NOTES[tool]}
                </Text>
              </Box>
            </Checkbox>
          ))}
        </VStack>
      </EditorRow>
      {tools.includes("links") && <LinksWarning />}
    </VStack>
  );
}
