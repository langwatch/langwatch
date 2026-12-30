from enum import Enum


class PutDataPrivacyRuleResponse200ConfigPiiLevel(str, Enum):
    CUSTOM = "custom"
    DISABLED = "disabled"
    ESSENTIAL = "essential"
    STRICT = "strict"

    def __str__(self) -> str:
        return str(self.value)
