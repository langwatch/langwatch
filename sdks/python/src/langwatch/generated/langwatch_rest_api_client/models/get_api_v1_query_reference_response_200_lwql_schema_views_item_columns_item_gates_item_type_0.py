from enum import Enum


class GetApiV1QueryReferenceResponse200LwqlSchemaViewsItemColumnsItemGatesItemType0(str, Enum):
    COSTS = "costs"
    INPUT = "input"
    OUTPUT = "output"
    RESTRICTED = "restricted"
    TOOLS = "tools"

    def __str__(self) -> str:
        return str(self.value)
