from enum import Enum


class PutDataPrivacyRuleResponse200ScopeType(str, Enum):
    DEPARTMENT = "DEPARTMENT"
    ORGANIZATION = "ORGANIZATION"
    PROJECT = "PROJECT"
    TEAM = "TEAM"

    def __str__(self) -> str:
        return str(self.value)
