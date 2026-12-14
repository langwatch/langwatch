from enum import Enum


class CreateAgentBodyType6ConfigInputSchemaUsedByAdditionalPropertyItem(str, Enum):
    CALL = "call"
    SETUP = "setup"
    TEARDOWN = "teardown"

    def __str__(self) -> str:
        return str(self.value)
