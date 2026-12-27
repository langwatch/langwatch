from enum import Enum


class PostApiTriggersCheckQueryResponse200Type0Subject(str, Enum):
    EVALUATIONS = "evaluations"
    TRACES = "traces"

    def __str__(self) -> str:
        return str(self.value)
