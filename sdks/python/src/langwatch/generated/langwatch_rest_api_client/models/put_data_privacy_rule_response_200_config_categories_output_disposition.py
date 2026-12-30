from enum import Enum


class PutDataPrivacyRuleResponse200ConfigCategoriesOutputDisposition(str, Enum):
    CAPTURE = "capture"
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)
