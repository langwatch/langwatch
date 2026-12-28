from enum import Enum


class PutDataPrivacyRuleResponse200ConfigCategoriesSystemDisposition(str, Enum):
    CAPTURE = "capture"
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)
