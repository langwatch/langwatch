from enum import Enum


class PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItemField(str, Enum):
    DAILYCAPUSD = "dailyCapUsd"
    ENDRULE = "endRule"
    LEVEL = "level"
    QUERY = "query"
    SCHEDULE = "schedule"

    def __str__(self) -> str:
        return str(self.value)
