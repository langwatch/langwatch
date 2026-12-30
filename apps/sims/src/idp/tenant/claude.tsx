import {
  Button,
  Checkbox,
  Inline,
  Input,
  Panel,
  Stack,
  Text,
} from "@langwatch/design-system-internal";
import { useState, type FormEvent } from "react";

import { claudeSchema, type TenantView } from "../api.ts";
import { RefusalCallout } from "../refusal-callout.tsx";
import { useAct } from "../use-act.ts";

/** Anthropic's console lets an app in testing list this many test users. */
const TEST_USERS_CAP = 10;

const splitEmails = ({ text }: { text: string }) =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

/**
 * Sign in with Claude's cases on this tenant: an app in testing that admits
 * only its test users, addresses Claude has not verified (no email_verified
 * claim) and Enterprise-managed people, who are always refused.
 */
export const ClaudePanel = ({ tenant, reload }: { tenant: TenantView; reload: () => void }) => {
  const { act, busy, refusal } = useAct({ onDone: reload });
  const current = tenant.claude;
  const [testing, setTesting] = useState(current?.testing ?? false);
  const [testUsers, setTestUsers] = useState((current?.testUsers ?? []).join(", "));
  const [unverified, setUnverified] = useState((current?.unverified ?? []).join(", "));
  const [enterprise, setEnterprise] = useState((current?.enterprise ?? []).join(", "));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await act({
      name: "claude",
      path: `/control/t/${tenant.id}/social/claude`,
      method: "POST",
      body: {
        testing,
        testUsers: splitEmails({ text: testUsers }),
        unverified: splitEmails({ text: unverified }),
        enterprise: splitEmails({ text: enterprise }),
      },
      schema: claudeSchema,
    });
  };
  return (
    <Panel title="Sign in with Claude" meta={testing ? "app in testing" : "live"}>
      <form onSubmit={(event) => void submit(event)}>
        <Stack gap={4}>
          <Text tone="secondary">
            {`Discovery at ${tenant.baseUrl}/social/claude/.well-known/openid-configuration. Each list takes comma-separated addresses of people on this tenant; the picker's Decline button sends access_denied back.`}
          </Text>
          <Checkbox
            label="App in testing"
            description={`Only the listed test users (at most ${TEST_USERS_CAP}) may sign in; everyone else gets access_denied.`}
            checked={testing}
            onChange={setTesting}
          />
          <Inline gap={3} align="end" wrap>
            <Input label="Test users" mono value={testUsers} onChange={setTestUsers} />
            <Input label="Unverified addresses" mono value={unverified} onChange={setUnverified} />
            <Input label="Enterprise-managed" mono value={enterprise} onChange={setEnterprise} />
            <Button type="submit" loading={busy === "claude"}>
              Save
            </Button>
          </Inline>
          <RefusalCallout refusal={refusal} />
        </Stack>
      </form>
    </Panel>
  );
};
