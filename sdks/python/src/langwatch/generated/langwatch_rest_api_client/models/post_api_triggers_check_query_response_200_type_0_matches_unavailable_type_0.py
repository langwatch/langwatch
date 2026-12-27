from enum import Enum


class PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0(str, Enum):
    TRACE_ID = "trace_id"
    VALUE = "value"

    def __str__(self) -> str:
        return str(self.value)
