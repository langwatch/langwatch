from enum import Enum


class ListDataPrivacyRulesResponse200RulesItemScopeType(str, Enum):
    DEPARTMENT = "DEPARTMENT"
    ORGANIZATION = "ORGANIZATION"
    PROJECT = "PROJECT"
    TEAM = "TEAM"

    def __str__(self) -> str:
        return str(self.value)
