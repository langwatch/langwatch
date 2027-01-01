from enum import Enum


class GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0(str, Enum):
    LABEL = "label"
    PASS_RATE = "pass_rate"
    SCORE = "score"

    def __str__(self) -> str:
        return str(self.value)
