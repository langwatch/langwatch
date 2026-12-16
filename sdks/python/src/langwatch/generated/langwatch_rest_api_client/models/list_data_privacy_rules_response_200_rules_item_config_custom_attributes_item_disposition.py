from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemDisposition(str, Enum):
    DROP = "drop"
    RESTRICT = "restrict"

    def __str__(self) -> str:
        return str(self.value)
