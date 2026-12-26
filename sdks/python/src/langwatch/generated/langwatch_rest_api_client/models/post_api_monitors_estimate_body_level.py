from enum import Enum


class PostApiMonitorsEstimateBodyLevel(str, Enum):
    BATCH = "batch"
    CONVERSATION = "conversation"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
