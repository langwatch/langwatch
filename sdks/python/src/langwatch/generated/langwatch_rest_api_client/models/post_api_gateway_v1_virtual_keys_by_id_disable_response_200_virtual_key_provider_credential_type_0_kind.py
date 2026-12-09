from enum import Enum


class PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0Kind(str, Enum):
    ANTHROPIC = "anthropic"
    ANTHROPIC_COMPATIBLE = "anthropic-compatible"
    AZURE_OPENAI = "azure-openai"
    BEDROCK = "bedrock"
    GEMINI = "gemini"
    OPENAI = "openai"
    OPENAI_COMPATIBLE = "openai-compatible"
    OPENROUTER = "openrouter"

    def __str__(self) -> str:
        return str(self.value)
