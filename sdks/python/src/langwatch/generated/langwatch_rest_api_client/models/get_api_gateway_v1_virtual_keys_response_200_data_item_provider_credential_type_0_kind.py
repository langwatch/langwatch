from enum import Enum


class GetApiGatewayV1VirtualKeysResponse200DataItemProviderCredentialType0Kind(str, Enum):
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
