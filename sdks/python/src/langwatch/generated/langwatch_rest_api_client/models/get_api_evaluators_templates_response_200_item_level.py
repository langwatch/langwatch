from enum import Enum


class GetApiEvaluatorsTemplatesResponse200ItemLevel(str, Enum):
    CONVERSATION = "conversation"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
