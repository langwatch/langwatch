from enum import Enum


class PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVariablesItemSourceType0(str, Enum):
    CONVERSATION_ID = "conversation_id"
    TRACE_DIGEST = "trace_digest"
    TRACE_ID = "trace_id"
    TRACE_INPUT = "trace_input"
    TRACE_OUTPUT = "trace_output"

    def __str__(self) -> str:
        return str(self.value)
