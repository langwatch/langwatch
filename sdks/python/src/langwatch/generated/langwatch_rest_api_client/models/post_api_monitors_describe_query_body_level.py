from enum import Enum


class PostApiMonitorsDescribeQueryBodyLevel(str, Enum):
    BATCH = "batch"
    CONVERSATION = "conversation"
    THREAD = "thread"
    TRACE = "trace"

    def __str__(self) -> str:
        return str(self.value)
