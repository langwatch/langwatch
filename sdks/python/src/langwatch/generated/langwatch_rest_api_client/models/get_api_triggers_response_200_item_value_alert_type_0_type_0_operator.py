from enum import Enum


class GetApiTriggersResponse200ItemValueAlertType0Type0Operator(str, Enum):
    EQ = "eq"
    GT = "gt"
    GTE = "gte"
    LT = "lt"
    LTE = "lte"

    def __str__(self) -> str:
        return str(self.value)
