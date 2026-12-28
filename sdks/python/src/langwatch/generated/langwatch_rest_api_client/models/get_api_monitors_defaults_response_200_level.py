from enum import Enum


class GetApiMonitorsDefaultsResponse200Level(str, Enum):
    BATCH = "batch"
    CONVERSATION = "conversation"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
