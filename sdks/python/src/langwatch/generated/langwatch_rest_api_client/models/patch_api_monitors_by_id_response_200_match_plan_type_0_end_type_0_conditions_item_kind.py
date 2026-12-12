from enum import Enum


class PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemKind(str, Enum):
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
