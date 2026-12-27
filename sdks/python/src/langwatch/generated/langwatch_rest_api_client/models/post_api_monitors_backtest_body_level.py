from enum import Enum


class PostApiMonitorsBacktestBodyLevel(str, Enum):
    BATCH = "batch"
    CONVERSATION = "conversation"
    THREAD = "thread"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
