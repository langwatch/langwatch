/**
 * What the daily checks of an online evaluation's judge found (ADR-283).
 * Spec: modules/monitor/specs/online-evaluation-review-screens.feature
 */
import { Card } from "@langwatch/design-system/card";
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type { EvaluationChecks, EvaluationRejudge } from "@langwatch/evaluation-contract";

import {
  agreementWithModelOf,
  canSwitchRejudge,
  hasThumbsCheck,
  rejudgeWordsOf,
  thumbsWordsOf,
} from "../../model/online-evaluation-checks.ts";

type Switch = Readonly<{
  canManage: boolean;
  isSwitching: boolean;
  onSwitch: (isOn: boolean) => void;
}>;

export function AutomaticChecksCard({
  checks,
  ...switching
}: { checks: EvaluationChecks } & Switch) {
  const { thumbs, rejudge } = checks;
  const { headline, detail } = thumbsWordsOf(thumbs);
  return (
    <Card title="Automatic checks" padding="lg" data-testid="review-checks">
      <VStack align="stretch" gap={4}>
        {hasThumbsCheck(checks) && (
          <VStack align="stretch" gap={0}>
            <Text textStyle="sm" fontWeight="semibold">
              {headline}
            </Text>
            <Text textStyle="sm" color="fg.muted">
              {detail}
            </Text>
          </VStack>
        )}
        {rejudge && <JudgedAgain rejudge={rejudge} {...switching} />}
      </VStack>
    </Card>
  );
}

function JudgedAgain({
  rejudge,
  canManage,
  isSwitching,
  onSwitch,
}: { rejudge: EvaluationRejudge } & Switch) {
  const { isOn } = rejudge;
  const found = agreementWithModelOf(rejudge);
  return (
    <HStack gap={3} align="start" data-testid="review-rejudge">
      <VStack align="stretch" gap={0} flex={1} minWidth={0}>
        <Text textStyle="sm" fontWeight="semibold">
          {`Judge again with a stronger model: ${isOn ? "on" : "off"}`}
        </Text>
        {found && <Text textStyle="sm">{found}</Text>}
        <Text textStyle="sm" color="fg.muted">
          {rejudgeWordsOf(rejudge)}
        </Text>
      </VStack>
      {canManage && canSwitchRejudge(rejudge) && (
        <Button
          size="sm"
          variant="outline"
          flexShrink={0}
          loading={isSwitching}
          onClick={() => onSwitch(!isOn)}
        >
          {isOn ? "Stop judging again" : "Judge again daily"}
        </Button>
      )}
    </HStack>
  );
}
