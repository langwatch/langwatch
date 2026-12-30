import { Checkbox } from "@langwatch/design-system/checkbox";
import { Drawer } from "@langwatch/design-system/drawer";
import {
  Field,
  HStack,
  Input,
  NativeSelect,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { addDays, nowInstant, toDate } from "@langwatch/time";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { useShowErrorToast } from "../../../../behavior/ops-feedback.ts";
import { useActivationCodeCommands } from "../../behavior/use-activation-code-commands.ts";
import {
  developerSeatsProblem,
  SERVICES,
  SERVICE_LABELS,
  type Service,
} from "../../model/license-terms.ts";
import { dateInputToISO } from "../elements/admin-cells.tsx";

/** The controls a failed submit can land on; wrappers that carry the state are skipped. */
const INVALID_CONTROL =
  'input[aria-invalid="true"], textarea[aria-invalid="true"], select[aria-invalid="true"]';

const UNKNOWN_ORGANIZATION = "No organisation with this id";

type PlanType = "GROWTH" | "PRO" | "ENTERPRISE" | "CUSTOM";
const PLANS: PlanType[] = ["ENTERPRISE", "GROWTH", "PRO", "CUSTOM"];

/** A code is useful for a month; a license it mints runs for a year. */
const DEFAULT_CODE_DAYS = 30;
const DEFAULT_TERM_DAYS = 365;

function isoDaysFromNow(days: number): string {
  return addDays(toDate(nowInstant()), days).toISOString().slice(0, 10);
}

interface Draft {
  organizationId: string;
  organizationName: string;
  email: string;
  planType: PlanType;
  maxMembers: string;
  maxMembersLite: string;
  maxMembersDeveloper: string;
  licenseTermDays: string;
  services: Service[];
  expiresOn: string;
  reusable: boolean;
}

// A code is the connected path: the license it mints syncs and refreshes on
// its own only while it names a hosted service, so every one starts included.
function emptyDraft(): Draft {
  return {
    organizationId: "",
    organizationName: "",
    email: "",
    planType: "ENTERPRISE",
    maxMembers: "25",
    maxMembersLite: "",
    maxMembersDeveloper: "",
    licenseTermDays: String(DEFAULT_TERM_DAYS),
    services: [...SERVICES],
    expiresOn: isoDaysFromNow(DEFAULT_CODE_DAYS),
    reusable: false,
  };
}

type Problems = Partial<
  Record<
    "organizationId" | "organizationName" | "email" | "maxMembersDeveloper" | "expiresOn",
    string
  >
>;

function problemsOf(draft: Draft): Problems {
  const problems: Problems = {};
  if (!draft.organizationId.trim()) problems.organizationId = "Enter the customer organization id.";
  if (!draft.organizationName.trim()) problems.organizationName = "Enter the customer name.";
  if (!draft.email.trim()) problems.email = "Enter a contact email.";
  if (!dateInputToISO(draft.expiresOn)) problems.expiresOn = "Choose a valid expiry date.";
  const developers = developerSeatsProblem(draft.maxMembersDeveloper);
  if (developers) problems.maxMembersDeveloper = developers;
  return problems;
}

/** Issues an activation code and shows it once: the registry holds only its
 * hash, so closing this drawer loses it — the fix is to issue another and
 * revoke this one. */
export function IssueActivationCodeDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [issued, setIssued] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [unknownOrganization, setUnknownOrganization] = useState<string | null>(null);
  const showErrorToast = useShowErrorToast();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const commands = useActivationCodeCommands();

  useEffect(() => {
    if (!open) return;
    setDraft(emptyDraft());
    setIssued(null);
    setAttempts(0);
    setUnknownOrganization(null);
  }, [open]);

  useEffect(() => {
    if (attempts === 0) return;
    formRef.current?.querySelector<HTMLElement>(INVALID_CONTROL)?.focus();
  }, [attempts]);

  const problems: Problems = attempts > 0 ? problemsOf(draft) : {};
  // The server answers that no organization has this id; the form says so on the field until
  // the operator changes it.
  if (unknownOrganization !== null && unknownOrganization === draft.organizationId.trim()) {
    problems.organizationId = UNKNOWN_ORGANIZATION;
  }

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (commands.issue.isPending) return;
    const expiresAt = dateInputToISO(draft.expiresOn);
    if (Object.keys(problemsOf(draft)).length > 0 || !expiresAt) {
      setAttempts((count) => count + 1);
      return;
    }
    commands.issue.mutate(
      {
        organizationId: draft.organizationId.trim(),
        organizationName: draft.organizationName.trim(),
        email: draft.email.trim(),
        planType: draft.planType,
        maxMembers: Number(draft.maxMembers),
        ...(draft.maxMembersLite.trim() === ""
          ? {}
          : { maxMembersLite: Number(draft.maxMembersLite) }),
        ...(draft.maxMembersDeveloper.trim() === ""
          ? {}
          : { maxMembersDeveloper: Number(draft.maxMembersDeveloper) }),
        licenseTermDays: Number(draft.licenseTermDays),
        services: draft.services,
        expiresAt,
        reusable: draft.reusable,
      },
      {
        onSuccess: (result) => setIssued(result.code),
        onError: (error: unknown) => {
          if (readHandledError(error)?.code === "organization_not_found") {
            setUnknownOrganization(draft.organizationId.trim());
            setAttempts((count) => count + 1);
            return;
          }
          showErrorToast({ error, fallbackTitle: "The activation code was not issued" });
        },
      },
    );
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="New activation code"
      size="md"
      footer={
        issued
          ? { cancel: { label: "Done", onClick: onClose } }
          : {
              cancel: { onClick: onClose },
              primaryAction: {
                label: "Issue code",
                type: "submit",
                form: formId,
                loading: commands.issue.isPending,
              },
            }
      }
    >
      {issued ? (
        <IssuedCode code={issued} />
      ) : (
        <form id={formId} ref={formRef} noValidate onSubmit={submit}>
          <VStack align="start" gap={4} width="full">
            <CustomerFields draft={draft} set={set} problems={problems} />
            <TermsFields draft={draft} set={set} problems={problems} />
            <Checkbox
              checked={draft.reusable}
              onCheckedChange={({ checked }) => set("reusable", checked === true)}
            >
              Reusable, for a customer rolling out several installs
            </Checkbox>
          </VStack>
        </form>
      )}
    </Drawer>
  );
}

type SetField = <K extends keyof Draft>(key: K, value: Draft[K]) => void;

function CustomerFields({
  draft,
  set,
  problems,
}: {
  draft: Draft;
  set: SetField;
  problems: Problems;
}) {
  return (
    <>
      <Field.Root invalid={problems.organizationId !== undefined}>
        <Field.Label>Customer organization id</Field.Label>
        <Input
          aria-invalid={problems.organizationId !== undefined || undefined}
          value={draft.organizationId}
          onChange={(event) => set("organizationId", event.target.value)}
          placeholder="organization_..."
        />
        <Field.ErrorText>{problems.organizationId}</Field.ErrorText>
      </Field.Root>
      <Field.Root invalid={problems.organizationName !== undefined}>
        <Field.Label>Customer name</Field.Label>
        <Input
          aria-invalid={problems.organizationName !== undefined || undefined}
          value={draft.organizationName}
          onChange={(event) => set("organizationName", event.target.value)}
          placeholder="ACME"
        />
        <Field.ErrorText>{problems.organizationName}</Field.ErrorText>
      </Field.Root>
      <Field.Root invalid={problems.email !== undefined}>
        <Field.Label>Contact email</Field.Label>
        <Input
          aria-invalid={problems.email !== undefined || undefined}
          value={draft.email}
          onChange={(event) => set("email", event.target.value)}
          placeholder="ops@acme.test"
        />
        <Field.ErrorText>{problems.email}</Field.ErrorText>
      </Field.Root>
    </>
  );
}

function TermsFields({
  draft,
  set,
  problems,
}: {
  draft: Draft;
  set: SetField;
  problems: Problems;
}) {
  return (
    <>
      <Field.Root>
        <Field.Label>Plan</Field.Label>
        <NativeSelect.Root>
          <NativeSelect.Field
            value={draft.planType}
            onChange={(event) => set("planType", event.target.value as PlanType)}
          >
            {PLANS.map((plan) => (
              <option key={plan} value={plan}>
                {plan}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </Field.Root>
      <HStack gap={4} width="full" align="start">
        <Field.Root>
          <Field.Label>Seats</Field.Label>
          <Input
            type="number"
            value={draft.maxMembers}
            onChange={(event) => set("maxMembers", event.target.value)}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>Lite member seats</Field.Label>
          <Input
            type="number"
            min={0}
            value={draft.maxMembersLite}
            onChange={(event) => set("maxMembersLite", event.target.value)}
            placeholder="Plan default"
          />
        </Field.Root>
        <Field.Root invalid={problems.maxMembersDeveloper !== undefined}>
          <Field.Label>Developer seats</Field.Label>
          <Input
            type="number"
            min={0}
            aria-invalid={problems.maxMembersDeveloper !== undefined || undefined}
            value={draft.maxMembersDeveloper}
            onChange={(event) => set("maxMembersDeveloper", event.target.value)}
            placeholder="None"
          />
          <Field.ErrorText>{problems.maxMembersDeveloper}</Field.ErrorText>
        </Field.Root>
      </HStack>
      <HStack gap={4} width="full" align="start">
        <Field.Root>
          <Field.Label>License term, in days</Field.Label>
          <Input
            type="number"
            value={draft.licenseTermDays}
            onChange={(event) => set("licenseTermDays", event.target.value)}
          />
          <Field.HelperText>Counted from the day the code is redeemed.</Field.HelperText>
        </Field.Root>
      </HStack>
      <VStack align="start" gap={2} width="full">
        <Text fontSize="sm" fontWeight="medium">
          Hosted services included
        </Text>
        <HStack gap={4}>
          {SERVICES.map((service) => (
            <Checkbox
              key={service}
              checked={draft.services.includes(service)}
              onCheckedChange={({ checked }) =>
                set(
                  "services",
                  checked === true
                    ? [...draft.services, service]
                    : draft.services.filter((s) => s !== service),
                )
              }
            >
              {SERVICE_LABELS[service]}
            </Checkbox>
          ))}
        </HStack>
        <Text fontSize="xs" color="fg.muted">
          The license the code mints syncs and refreshes on its own only while it names one.
        </Text>
      </VStack>
      <Field.Root invalid={problems.expiresOn !== undefined}>
        <Field.Label>Code expires on</Field.Label>
        <Input
          type="date"
          aria-invalid={problems.expiresOn !== undefined || undefined}
          value={draft.expiresOn}
          onChange={(event) => set("expiresOn", event.target.value)}
        />
        <Field.ErrorText>{problems.expiresOn}</Field.ErrorText>
      </Field.Root>
    </>
  );
}

function IssuedCode({ code }: { code: string }) {
  return (
    <VStack align="start" gap={3} width="full">
      <Text fontWeight="medium">Activation code</Text>
      <Text fontSize="sm" color="fg.muted">
        Copy it now and send it to the customer. Only a hash of it is stored, so it cannot be shown
        again. If it is lost, issue another and revoke this one.
      </Text>
      <Input
        readOnly
        value={code}
        fontFamily="mono"
        fontSize="lg"
        onFocus={(event) => event.target.select()}
      />
    </VStack>
  );
}
