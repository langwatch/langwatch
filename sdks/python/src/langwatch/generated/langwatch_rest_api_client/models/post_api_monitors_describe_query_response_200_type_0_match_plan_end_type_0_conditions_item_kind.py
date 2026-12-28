from enum import Enum


class PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0ConditionsItemKind(str, Enum):
    ATTRIBUTE = "attribute"
    CUSTOM = "custom"
    EVALUATION = "evaluation"
    MODEL = "model"
    PERIOD = "period"
    SPAN = "span"
    TEXT_CONTAINS = "text_contains"
    TRACE_FIELD = "trace_field"

    def __str__(self) -> str:
        return str(self.value)
