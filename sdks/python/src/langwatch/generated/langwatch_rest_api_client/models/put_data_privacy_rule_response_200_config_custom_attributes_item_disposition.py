from enum import Enum


class PutDataPrivacyRuleResponse200ConfigCustomAttributesItemDisposition(str, Enum):
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)
