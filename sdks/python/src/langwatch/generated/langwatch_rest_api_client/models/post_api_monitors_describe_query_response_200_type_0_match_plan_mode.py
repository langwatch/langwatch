from enum import Enum


class PostApiMonitorsDescribeQueryResponse200Type0MatchPlanMode(str, Enum):
    CONVERSATION_END = "conversation_end"
    MICROBATCH = "microbatch"
    SCHEDULED = "scheduled"
    STREAMING = "streaming"

    def __str__(self) -> str:
        return str(self.value)
