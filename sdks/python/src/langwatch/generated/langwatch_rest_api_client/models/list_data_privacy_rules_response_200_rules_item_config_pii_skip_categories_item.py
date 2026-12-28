from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemConfigPiiSkipCategoriesItem(str, Enum):
    INPUT = "input"
    OUTPUT = "output"
    SYSTEM = "system"
    TOOLS = "tools"

    def __str__(self) -> str:
        return str(self.value)
