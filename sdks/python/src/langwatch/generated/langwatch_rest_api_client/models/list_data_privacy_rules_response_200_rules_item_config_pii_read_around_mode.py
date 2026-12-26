from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundMode(str, Enum):
    COUNT = "count"
    REDACT = "redact"

    def __str__(self) -> str:
        return str(self.value)
