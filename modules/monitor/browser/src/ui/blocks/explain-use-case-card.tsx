import { Card } from "@langwatch/design-system/card";
import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
/**
 * The first card of the gallery: when no template says it, the member describes the use case and
 * Langy proposes the evaluation. Starts from what the search typed.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { ArrowRight, Sparkles } from "lucide-react";

export function ExplainUseCaseCard({
  search,
  onDescribe,
}: {
  search: string;
  onDescribe: () => void;
}) {
  const word = search.trim();
  const from = word.length > 0 ? `, starting from “${word}”` : "";
  return (
    <Card variant="nested" tone="orange" placeholder padding="md" data-testid="explain-use-case">
      <HStack gap={3} align="center" flexWrap={{ base: "wrap", md: "nowrap" }}>
        <Box
          width="34px"
          height="34px"
          borderRadius="lg"
          display="grid"
          placeItems="center"
          bg="orange.solid"
          color="orange.contrast"
          flexShrink={0}
          aria-hidden
        >
          <Sparkles size={18} />
        </Box>
        <VStack align="stretch" gap={0.5} flex={1} minWidth={0}>
          <Text textStyle="md" fontWeight="semibold">
            Explain my use case
          </Text>
          <Text textStyle="sm" color="fg.muted">
            Say what good or bad looks like{from}. Langy proposes the evaluation and opens it in the
            editor.
          </Text>
        </VStack>
        <Button
          size="xs"
          variant="outline"
          colorPalette="orange"
          onClick={onDescribe}
          data-testid="explain-describe"
        >
          Describe it <ArrowRight size={12} aria-hidden />
        </Button>
      </HStack>
    </Card>
  );
}
