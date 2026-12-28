from enum import Enum


class GetApiEvaluatorsTemplatesResponse200ItemUseCasesItem(str, Enum):
    CODING = "coding"
    COPILOT = "copilot"
    FINANCIAL = "financial"
    KNOWLEDGE = "knowledge"
    SALES = "sales"
    SUPPORT = "support"
    VOICE = "voice"
    WORKFLOW = "workflow"

    def __str__(self) -> str:
        return str(self.value)
