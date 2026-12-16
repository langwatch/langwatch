from enum import Enum


class DeleteDataPrivacyRuleBodyScopeScopeType(str, Enum):
    DEPARTMENT = "DEPARTMENT"
    ORGANIZATION = "ORGANIZATION"
    PROJECT = "PROJECT"
    TEAM = "TEAM"

    def __str__(self) -> str:
        return str(self.value)
