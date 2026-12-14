from enum import Enum


class GetApiMonitorsResponse200ItemMatchPlanType0Mode(str, Enum):
    CONVERSATION_END = "conversation_end"
    MICROBATCH = "microbatch"
    SCHEDULED = "scheduled"
    STREAMING = "streaming"

    def __str__(self) -> str:
        return str(self.value)
