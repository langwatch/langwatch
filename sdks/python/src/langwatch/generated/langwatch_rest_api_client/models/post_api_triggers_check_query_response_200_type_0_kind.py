from enum import Enum


class PostApiTriggersCheckQueryResponse200Type0Kind(str, Enum):
    ALERT = "ALERT"
    AUTOMATION = "AUTOMATION"

    def __str__(self) -> str:
        return str(self.value)
