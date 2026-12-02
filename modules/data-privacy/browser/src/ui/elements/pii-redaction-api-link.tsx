import { Link } from "@langwatch/browser-host/link";

/** Where the redact-and-restore guide for agents lives. */
export const PII_REDACTION_API_DOCS_URL = "https://docs.langwatch.ai/platform/pii-redaction-api";

/** Points from the trace redaction settings to redacting in the agent itself. */
export function PiiRedactionApiLink() {
  return (
    <Link href={PII_REDACTION_API_DOCS_URL} target="_blank" fontSize="xs" color="blue.fg">
      Learn how to redact and restore PII in your agent
    </Link>
  );
}
