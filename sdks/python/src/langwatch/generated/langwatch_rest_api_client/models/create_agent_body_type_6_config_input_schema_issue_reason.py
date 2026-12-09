from enum import Enum


class CreateAgentBodyType6ConfigInputSchemaIssueReason(str, Enum):
    CODE_ERROR = "code_error"
    TIMED_OUT = "timed_out"
    UNAVAILABLE = "unavailable"

    def __str__(self) -> str:
        return str(self.value)
