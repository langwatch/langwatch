from enum import Enum


class PutDataPrivacyRuleResponse200ConfigPiiReadAroundMode(str, Enum):
    COUNT = "count"
    REDACT = "redact"

    def __str__(self) -> str:
        return str(self.value)
