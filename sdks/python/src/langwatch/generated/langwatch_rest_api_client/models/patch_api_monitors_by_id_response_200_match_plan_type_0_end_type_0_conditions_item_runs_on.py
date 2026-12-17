from enum import Enum


class PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemRunsOn(str, Enum):
    ARRIVING_TRACE = "arriving_trace"
    CONVERSATION = "conversation"
    TRACE_MICROBATCH = "trace_microbatch"
    WINDOW = "window"

    def __str__(self) -> str:
        return str(self.value)
