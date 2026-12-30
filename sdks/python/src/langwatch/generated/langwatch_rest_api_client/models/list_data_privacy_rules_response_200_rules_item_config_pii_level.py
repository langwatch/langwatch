from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigPiiLevel(str, Enum):
    CUSTOM = "custom"
    DISABLED = "disabled"
    ESSENTIAL = "essential"
    STRICT = "strict"

    def __str__(self) -> str:
        return str(self.value)
