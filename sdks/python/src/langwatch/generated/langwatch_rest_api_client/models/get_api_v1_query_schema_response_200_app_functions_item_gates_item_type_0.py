from enum import Enum


class GetApiV1QuerySchemaResponse200AppFunctionsItemGatesItemType0(str, Enum):
    COSTS = "costs"
    INPUT = "input"
    OUTPUT = "output"
    TOOLS = "tools"

    def __str__(self) -> str:
        return str(self.value)
