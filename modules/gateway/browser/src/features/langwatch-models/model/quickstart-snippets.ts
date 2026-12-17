import {
  LANGWATCH_MODELS_QUICKSTART_BODY,
  LANGWATCH_MODELS_QUICKSTART_PATH,
} from "@langwatch/gateway-contract";

export type QuickstartLanguage = "curl" | "python" | "typescript";

export type QuickstartSnippet = Readonly<{
  value: QuickstartLanguage;
  label: string;
  language: string;
  code: string;
}>;

/** The address of the call: the gateway's base URL, with `/v1` once whether or not it has it. */
export function quickstartEndpointOf({ gatewayBaseUrl }: { gatewayBaseUrl: string }): string {
  const base = gatewayBaseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  return `${base}/v1${LANGWATCH_MODELS_QUICKSTART_PATH}`;
}

/** The one request body, written the same way in every snippet. */
export const QUICKSTART_BODY_TEXT = JSON.stringify(LANGWATCH_MODELS_QUICKSTART_BODY, null, 2);

/** The body with every line after the first pushed in, so it sits under the line that opens it. */
function bodyIndented({ spaces }: { spaces: number }): string {
  return QUICKSTART_BODY_TEXT.replaceAll("\n", `\n${" ".repeat(spaces)}`);
}

/** The curl, Python and TypeScript snippets of the one call; the key comes from the environment. */
export function quickstartSnippetsOf({
  endpoint,
}: {
  endpoint: string;
}): readonly QuickstartSnippet[] {
  return [
    {
      value: "curl",
      label: "curl",
      language: "bash",
      code: [
        `curl -X POST ${endpoint} \\`,
        `  -H "Authorization: Bearer $LANGWATCH_API_KEY" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d '${QUICKSTART_BODY_TEXT}'`,
      ].join("\n"),
    },
    {
      value: "python",
      label: "Python",
      language: "python",
      code: [
        "import os",
        "import requests",
        "",
        "response = requests.post(",
        `    "${endpoint}",`,
        `    headers={"Authorization": f"Bearer {os.environ['LANGWATCH_API_KEY']}"},`,
        `    json=${bodyIndented({ spaces: 4 })},`,
        ")",
        "print(response.json())",
      ].join("\n"),
    },
    {
      value: "typescript",
      label: "TypeScript",
      language: "typescript",
      code: [
        `const response = await fetch("${endpoint}", {`,
        `  method: "POST",`,
        "  headers: {",
        "    Authorization: `Bearer ${process.env.LANGWATCH_API_KEY}`,",
        `    "Content-Type": "application/json",`,
        "  },",
        `  body: JSON.stringify(${bodyIndented({ spaces: 2 })}),`,
        "});",
        "console.log(await response.json());",
      ].join("\n"),
    },
  ];
}
