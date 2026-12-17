from enum import Enum


class PutDataPrivacyRuleBodyConfigPiiLevel(str, Enum):
    CUSTOM = "custom"
    DISABLED = "disabled"
    ESSENTIAL = "essential"
    STRICT = "strict"

    def __str__(self) -> str:
        return str(self.value)
