from enum import Enum


class GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemItem(str, Enum):
    CONVERSATION = "conversation"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
