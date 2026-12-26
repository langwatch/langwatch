from enum import Enum


class GetApiInsightsByIdReactionsResponse200MembersItemReactionType0(str, Enum):
    DONE = "done"
    KEPT = "kept"
    POSTPONED = "postponed"

    def __str__(self) -> str:
        return str(self.value)
