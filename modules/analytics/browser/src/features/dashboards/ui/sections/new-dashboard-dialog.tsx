/**
 * "New dashboard": a name, where it belongs and who can see it. A dashboard belongs where it is
 * made, so Product is shown, not asked: the product whose "+" opened this, or blank at the top of
 * Dashboards. Create stores it, then it opens. Mounted while open, so each opening starts fresh.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import {
  type DashboardHomeProduct,
  type DashboardProduct,
  type DashboardScope,
  homeAllowsScope,
} from "@langwatch/dashboard-contract";
import { Dialog } from "@langwatch/design-system/dialog";
import { InputGroup } from "@langwatch/design-system/input-group";
import { Button, Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { Radio, RadioGroup } from "@langwatch/design-system/radio";
import { Boxes, Building2, type LucideIcon, UserRound, Waypoints } from "lucide-react";
import { useRef, useState } from "react";

import { useNewBoardChat } from "../../langy/behavior/use-board-langy.ts";
import {
  defaultScopeIn,
  firstUntitledName,
  HOME_PRODUCT_LABELS,
} from "../../model/organization-library.ts";
import {
  type PersonalProjectHold,
  PersonalProjectHoldNote,
} from "../blocks/personal-project-hold.tsx";

/** Each product's icon, as the product picker draws it. */
const PRODUCT_ICONS: Readonly<Record<DashboardHomeProduct, LucideIcon>> = {
  "llm-ops": Boxes,
  me: UserRound,
  gateway: Waypoints,
  governance: Building2,
};

/** One choice of who can see the new board. */
type SharingChoice = { scope: DashboardScope; title: string; hint: string };

/** Who may see it, the product's default first; the scopes past Project need `mayShare`. */
function sharingChoices({
  product,
  projectName,
  organizationName,
  mayShare,
}: {
  product: DashboardProduct;
  projectName: string;
  organizationName: string;
  mayShare: boolean;
}): SharingChoice[] {
  const project: SharingChoice[] = homeAllowsScope({ homeProduct: product, scope: "PROJECT" })
    ? [{ scope: "PROJECT", title: "Project", hint: `Everyone in ${projectName}` }]
    : [];
  // Another scope asks analytics:update too, so a seat without it is offered Project alone.
  if (!mayShare) return project;
  const organization: SharingChoice = {
    scope: "ORGANIZATION",
    title: "Organization",
    hint: `Everyone in ${organizationName}`,
  };
  const onlyMe: SharingChoice = {
    scope: "PRIVATE",
    title: "Only me",
    hint: "You can share it later",
  };
  if (defaultScopeIn(product) === "PRIVATE") return [onlyMe, organization];
  return [...project, organization, onlyMe];
}

/**
 * Whether the member is offered any scope for a board made in `product`: Project where it has
 * projects, the others with `mayShare`. Where there is none, no create is offered at all.
 */
export function hasSharingChoice({
  product,
  mayShare,
}: {
  product: DashboardProduct;
  mayShare: boolean;
}): boolean {
  return mayShare || homeAllowsScope({ homeProduct: product, scope: "PROJECT" });
}

function NameField({ name, onName }: { name: string; onName: (name: string) => void }) {
  return (
    <Field.Root invalid={!name.trim()}>
      <Field.Label>Name</Field.Label>
      {/* The dialog focuses its first field, so the name opens selected. */}
      <Input
        value={name}
        onChange={(event) => onName(event.target.value)}
        onFocus={(event) => event.target.select()}
      />
      <Field.ErrorText>Give the dashboard a name.</Field.ErrorText>
    </Field.Root>
  );
}

/** A product by the name its picker shows: in LLM Ops, the project's. */
function placeName({ product, projectName }: { product: DashboardProduct; projectName: string }) {
  if (product === null) return "";
  return product === "llm-ops" ? projectName : HOME_PRODUCT_LABELS[product];
}

/** Where the board belongs, read-only: it follows where it is made. Blank with no product. */
function ProductField({ product, place }: { product: DashboardProduct; place: string }) {
  const Icon = product && PRODUCT_ICONS[product];
  return (
    <Field.Root readOnly>
      <Field.Label>Product</Field.Label>
      <InputGroup width="full" {...(Icon ? { startElement: <Icon size={14} aria-hidden /> } : {})}>
        <Input value={place} readOnly background="bg.muted" cursor="default" />
      </InputGroup>
      <Field.HelperText>
        {product === null ? "Shows only under Dashboards." : `Shows in the ${place} menu.`}
      </Field.HelperText>
    </Field.Root>
  );
}

/** Who can see the new board: its project, the whole organization, or only its maker. */
function SharingFieldset({
  scope,
  onScope,
  choices,
}: {
  scope: DashboardScope;
  onScope: (scope: DashboardScope) => void;
  choices: readonly SharingChoice[];
}) {
  return (
    <VStack as="fieldset" align="stretch" gap={1.5}>
      <Text as="legend" textStyle="caption" fontWeight="medium" color="fg.muted">
        Who can see it
      </Text>
      <RadioGroup
        value={scope}
        onValueChange={(details: { value: string | null }) => {
          const picked = choices.find((choice) => choice.scope === details.value);
          if (picked) onScope(picked.scope);
        }}
      >
        <VStack align="stretch" gap={2}>
          {choices.map((choice) => (
            <Radio key={choice.scope} value={choice.scope}>
              <VStack align="start" gap={0}>
                <Text textStyle="bodySm" fontWeight="medium">
                  {choice.title}
                </Text>
                <Text textStyle="caption" color="fg.muted">
                  {choice.hint}
                </Text>
              </VStack>
            </Radio>
          ))}
        </VStack>
      </RadioGroup>
    </VStack>
  );
}

export function NewDashboardDialog({
  product,
  takenNames,
  projectName,
  organizationName,
  mayShare,
  hold,
  isCreating,
  onCreate,
  onClose,
}: {
  /** The product it is made in; null at the top of Dashboards. */
  product: DashboardProduct;
  /** The names boards made there already have, so a new one is numbered past them. */
  takenNames: readonly string[];
  /** The project it is made in; said only in LLM Ops, where the product is a project. */
  projectName: string;
  organizationName: string;
  /** Whether the member may make it Only me or Organization there too. */
  mayShare: boolean;
  /** Why it has nowhere to be kept yet: said in place of who can see it, and Create waits. */
  hold?: PersonalProjectHold | undefined;
  isCreating: boolean;
  /**
   * Stores the board; true once stored, which closes it. False keeps the dialog open with what was
   * entered, so Create can be pressed again.
   */
  onCreate: (input: {
    name: string;
    scope: DashboardScope;
    homeProduct: DashboardProduct;
  }) => Promise<boolean>;
  onClose: () => void;
}) {
  const choices = sharingChoices({ product, projectName, organizationName, mayShare });
  const preferred = defaultScopeIn(product);
  const [name, setName] = useState(() => firstUntitledName(takenNames));
  const [scope, setScope] = useState<DashboardScope>(() =>
    choices.some((choice) => choice.scope === preferred)
      ? preferred
      : (choices[0]?.scope ?? preferred),
  );
  const canCreate = !hold && name.trim() !== "" && choices.some((choice) => choice.scope === scope);
  const startBoardChat = useNewBoardChat();
  // Set before `isCreating` re-renders, so a second press in the same tick stores nothing.
  const submitting = useRef(false);

  const submit = async () => {
    if (submitting.current || isCreating || !canCreate) return;
    submitting.current = true;
    const made = { name: name.trim(), scope, homeProduct: product };
    const stored = await onCreate(made).finally(() => {
      submitting.current = false;
    });
    if (!stored) return;
    onClose();
    // A new board is a new question, so the chat about the last one does not carry over.
    startBoardChat({ name: made.name });
  };

  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      title="New dashboard"
      busy={isCreating}
      showCloseButton={false}
      onSubmit={() => void submit()}
      footerContent={
        <CreateFooter isCreating={isCreating} canCreate={canCreate} onCancel={onClose} />
      }
    >
      <VStack align="stretch" gap={4}>
        <NameField name={name} onName={setName} />
        <ProductField product={product} place={placeName({ product, projectName })} />
        {hold ? (
          <PersonalProjectHoldNote hold={hold} />
        ) : (
          <SharingFieldset scope={scope} onScope={setScope} choices={choices} />
        )}
      </VStack>
    </Dialog>
  );
}

/** The approved design's teal Create, which the frame's accent primary cannot paint. */
function CreateFooter({
  isCreating,
  canCreate,
  onCancel,
}: {
  isCreating: boolean;
  canCreate: boolean;
  onCancel: () => void;
}) {
  return (
    <HStack justify="flex-end" gap={2} width="full">
      <Button size="sm" variant="ghost" disabled={isCreating} onClick={onCancel}>
        Cancel
      </Button>
      <Button
        size="sm"
        type="submit"
        colorPalette="teal"
        disabled={!canCreate}
        loading={isCreating}
      >
        Create
      </Button>
    </HStack>
  );
}
