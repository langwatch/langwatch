from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsDisposition(str, Enum):
    CAPTURE = "capture"
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)
