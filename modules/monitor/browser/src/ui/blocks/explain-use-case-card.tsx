import { Card } from "@langwatch/design-system/card";
import { Box, Button, HStack, Text } from "@langwatch/design-system/primitives";
/**
 * The first card of the gallery: when no template says it, the member describes the use case and
 * Langy proposes the evaluation. Starts from what the search typed.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { ArrowRight, Sparkles } from "lucide-react";

export function ExplainUseCaseCard({ onDescribe }: { onDescribe: () => void }) {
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
        <Text textStyle="md" fontWeight="semibold" flex={1} minWidth={0}>
          Explain my use case
        </Text>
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
