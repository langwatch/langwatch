from enum import Enum


class PatchApiMonitorsByIdResponse200MatchPlanType0Mode(str, Enum):
    CONVERSATION_END = "conversation_end"
    MICROBATCH = "microbatch"
    SCHEDULED = "scheduled"
    STREAMING = "streaming"

    def __str__(self) -> str:
        return str(self.value)
