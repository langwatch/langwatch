from enum import Enum


class GetApiV1QuerySchemaResponse200ViewsItemColumnsItemGatesItemType0(str, Enum):
    COSTS = "costs"
    INPUT = "input"
    OUTPUT = "output"
    RESTRICTED = "restricted"
    TOOLS = "tools"

    def __str__(self) -> str:
        return str(self.value)
