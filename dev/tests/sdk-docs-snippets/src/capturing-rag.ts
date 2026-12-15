// Snippet from docs/integration/typescript/tutorials/capturing-rag.mdx
import { getLangWatchTracer } from "langwatch";
import type { LangWatchSpanRAGContext } from "langwatch/observability";

import { captureSpans, check, ioOf, shown } from "./harness.ts";

const spans = captureSpans();
const tracer = getLangWatchTracer("rag-example");

async function generateAnswerFromContext(contexts: string[], userQuery: string): Promise<string> {
  return await tracer.withActiveSpan("GenerateAnswerFromContext", async (span) => {
    span.setType("llm");
    span.setRequestModel("gpt-6-luna");
    const response = `Based on the context, the answer to '${userQuery}' is...`;
    span.setInput("text", `Contexts: ${contexts.join(", ")}\nQuery: ${userQuery}`);
    span.setOutput("text", response);
    return response;
  });
}

async function performRAG(userQuery: string): Promise<string> {
  return await tracer.withActiveSpan(
    "My Custom RAG Process",
    async (span, query: string) => {
      span.setType("rag");
      const retrievedDocs = [
        "LangWatch helps monitor LLM applications.",
        "RAG combines retrieval with generation for better answers.",
        "TypeScript is a popular language for AI development.",
      ];
      const ragContexts: LangWatchSpanRAGContext[] = retrievedDocs.map((content, index) => ({
        document_id: `doc${index + 1}`,
        chunk_id: `chunk${index + 1}`,
        content,
      }));
      span.setRAGContexts(ragContexts);

      const finalAnswer = await generateAnswerFromContext(retrievedDocs, query);
      return finalAnswer;
    },
    userQuery,
  );
}

async function handleUserQuestion(question: string): Promise<string> {
  return await tracer.withActiveSpan("User Question Handler", async (span) => {
    span.setInput("text", question);
    span.setAttributes({ user_id: "example_user_123" });
    const answer = await performRAG(question);
    span.setOutput("text", answer);
    return answer;
  });
}

const answer = await handleUserQuestion("What is LangWatch used for?");
console.log(`Answer: ${answer}`);
await spans.flush();

const rag = spans.span("My Custom RAG Process");
const io = ioOf(rag?.attributes);
console.log(`RAG span attributes: input=${shown(io.input)} output=${shown(io.output)}`);
check(
  "RAG span records its contexts",
  typeof rag?.attributes["langwatch.rag.contexts"] === "string",
);
check(
  "RAG span input is the query",
  io.input === JSON.stringify({ type: "text", value: "What is LangWatch used for?" }),
);
check(
  "RAG span output is the answer",
  io.output === JSON.stringify({ type: "text", value: answer }),
);

await spans.shutdown();
