from enum import Enum


class PostApiMonitorsEstimateResponse200Type0PricingBasis(str, Enum):
    DECISION_RATE = "decision_rate"
    MODEL_RATE = "model_rate"
    NO_MODEL_CALL = "no_model_call"
    OWN_MODEL = "own_model"
    ROUTED_JUDGE_PRICE = "routed_judge_price"
    UNPRICED = "unpriced"

    def __str__(self) -> str:
        return str(self.value)
