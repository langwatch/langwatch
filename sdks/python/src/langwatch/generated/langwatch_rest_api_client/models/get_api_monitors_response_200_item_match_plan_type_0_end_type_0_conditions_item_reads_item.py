from enum import Enum


class GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemReadsItem(str, Enum):
    EVALUATIONS = "evaluations"
    SPANS = "spans"
    SPAN_CONTENT = "span_content"
    TRACE = "trace"
    TRACE_CONTENT = "trace_content"

    def __str__(self) -> str:
        return str(self.value)
