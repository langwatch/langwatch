from enum import Enum


class CreateStaffAccessRequestBodyApiKeyActionAction(str, Enum):
    REVOKE = "revoke"
    ROTATE = "rotate"

    def __str__(self) -> str:
        return str(self.value)
