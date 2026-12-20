package providers

import (
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func embeddingParamsOf(t *testing.T, provider bfschemas.ModelProvider, model, body string) map[string]interface{} {
	t.Helper()
	req, err := buildEmbeddingRequest(&domain.Request{Body: []byte(body)}, provider, model)
	if err != nil {
		t.Fatalf("buildEmbeddingRequest: %v", err)
	}
	if req.Params == nil {
		return map[string]interface{}{}
	}
	return req.Params.ExtraParams
}

// Spec: specs/ai-gateway/bedrock-cohere-embedding-input-type.feature
//
// @scenario "A Bedrock Cohere embedding call with no input type is sent as search_document"
func TestBedrockCohereEmbeddingsDefaultToDocumentInputType(t *testing.T) {
	body := `{"model":"bedrock/cohere.embed-multilingual-v3","input":["a","b"],"encoding_format":"float"}`
	params := embeddingParamsOf(t, bfschemas.Bedrock, "cohere.embed-multilingual-v3", body)
	if params["input_type"] != "search_document" {
		t.Fatalf("input_type = %v, want search_document", params["input_type"])
	}
}

// Spec: specs/ai-gateway/bedrock-cohere-embedding-input-type.feature
//
// @scenario "A Bedrock Cohere embedding call keeps the caller's input type"
func TestBedrockCohereEmbeddingsKeepTheCallersInputType(t *testing.T) {
	body := `{"model":"bedrock/eu.cohere.embed-v4:0","input":["a"],"input_type":"search_query"}`
	params := embeddingParamsOf(t, bfschemas.Bedrock, "eu.cohere.embed-v4:0", body)
	if params["input_type"] != "search_query" {
		t.Fatalf("input_type = %v, want search_query", params["input_type"])
	}
}

// Spec: specs/ai-gateway/bedrock-cohere-embedding-input-type.feature
//
// @scenario "Other embedding models get no input type"
func TestOtherEmbeddingsGetNoInputType(t *testing.T) {
	body := `{"model":"bedrock/amazon.titan-embed-text-v2:0","input":["a"]}`
	if _, ok := embeddingParamsOf(t, bfschemas.Bedrock, "amazon.titan-embed-text-v2:0", body)["input_type"]; ok {
		t.Fatal("titan got an input_type")
	}
	openai := `{"model":"openai/text-embedding-3-small","input":["a"]}`
	if _, ok := embeddingParamsOf(t, bfschemas.OpenAI, "text-embedding-3-small", openai)["input_type"]; ok {
		t.Fatal("openai got an input_type")
	}
}
