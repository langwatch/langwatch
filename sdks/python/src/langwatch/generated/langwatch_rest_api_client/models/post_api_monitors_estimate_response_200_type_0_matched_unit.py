from enum import Enum


class PostApiMonitorsEstimateResponse200Type0MatchedUnit(str, Enum):
    CONVERSATION = "conversation"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
