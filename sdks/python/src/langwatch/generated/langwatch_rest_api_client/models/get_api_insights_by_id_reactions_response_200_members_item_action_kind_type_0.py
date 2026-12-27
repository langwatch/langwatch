from enum import Enum


class GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0(str, Enum):
    ACTION = "action"
    COMMENT = "comment"

    def __str__(self) -> str:
        return str(self.value)
