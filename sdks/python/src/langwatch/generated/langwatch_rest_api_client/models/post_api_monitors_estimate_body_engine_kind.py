from enum import Enum


class PostApiMonitorsEstimateBodyEngineKind(str, Enum):
    AGENT = "agent"
    CODE = "code"
    DECISION = "decision"
    LLM_JUDGE = "llm_judge"
    PII = "pii"
    QUERY = "query"
    SPECIALISED = "specialised"

    def __str__(self) -> str:
        return str(self.value)
