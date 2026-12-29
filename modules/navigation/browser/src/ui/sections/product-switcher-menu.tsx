import { Menu } from "@langwatch/design-system/menu";
import type { ButtonProps } from "@langwatch/design-system/primitives";
import { Box, Button, HStack, Portal, Text, VStack } from "@langwatch/design-system/primitives";
import { Check, ChevronsUpDown, type LucideIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { useHasOrganizationLibrary, useProductHome } from "../../behavior/use-product-home.ts";
import { useReachableProducts } from "../../behavior/use-reachable-products.ts";
import { writeDashboardsSidebarHint } from "../../model/dashboards-sidebar-hint.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import {
  OPERATIONS_CONSOLE,
  PRODUCTS,
  type ProductDefinition,
  type ProductId,
  productById,
} from "../../model/products.ts";

/** The trigger reads as a raised pill on the top bar's gray. */
const productPillStyle = {
  variant: "ghost",
  textStyle: "bodySm",
  fontWeight: "medium",
  paddingX: 2.5,
  height: "28px",
  minWidth: 0,
  color: "fg",
  gap: 2,
  backgroundColor: "bg.panel",
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: "border",
  borderRadius: "lg",
  boxShadow: "0 1px 2px color-mix(in srgb, var(--chakra-colors-bg-scrim) 5%, transparent)",
  _hover: { backgroundColor: "bg.panel", borderColor: "border.emphasized" },
} satisfies ButtonProps;

function SwitcherEntry({
  icon: Icon,
  label,
  pitch,
  trailing,
}: {
  icon: LucideIcon;
  label: string;
  pitch: string;
  trailing?: ReactNode;
}) {
  return (
    <VStack align="start" gap={0.5} width="full">
      <HStack gap={2} width="full">
        <Icon size={13} color="var(--chakra-colors-fg-muted)" />
        <Text textStyle="label">{label}</Text>
        {trailing}
      </HStack>
      <Text textStyle="micro" color="fg.muted" paddingLeft="21px">
        {pitch}
      </Text>
    </VStack>
  );
}

type MenuGroup = Readonly<{
  id: string;
  title?: (names: { organizationName: string | undefined }) => string;
  has: (product: ProductDefinition) => boolean;
}>;

/**
 * Whose work each product holds, so my coding agents never read as one of the team's apps.
 * Dashboards leads with no title: it gathers from all of them.
 */
const MENU_GROUPS: readonly MenuGroup[] = [
  { id: "dashboards", has: ({ id }) => id === "dashboards" },
  { id: "personal", title: () => "Your work", has: ({ scopeKind }) => scopeKind === "personal" },
  {
    id: "project",
    title: () => "Your team",
    has: ({ id, scopeKind }) => scopeKind === "project" && id !== "dashboards",
  },
  {
    id: "organization",
    title: ({ organizationName }) =>
      organizationName ? `All of ${organizationName}` : "Whole organization",
    has: ({ scopeKind }) => scopeKind === "organization",
  },
];

/** The menu until the organization's Dashboards is known to be on: one plain list. */
const ONE_LIST: readonly MenuGroup[] = [{ id: "all", has: () => true }];

function ProductItem({
  product,
  isActive,
  isOpenable,
  onOpen,
}: {
  product: ProductDefinition;
  isActive: boolean;
  isOpenable: boolean;
  onOpen: () => void;
}) {
  return (
    <Menu.Item
      value={product.id}
      disabled={!isActive && !isOpenable}
      onClick={onOpen}
      paddingY={2}
      borderRadius="lg"
      marginBottom="1px"
    >
      <SwitcherEntry
        icon={product.icon}
        label={product.label}
        pitch={product.pitch}
        trailing={
          isActive && (
            <Box marginLeft="auto" display="flex">
              <Check size={13} aria-label="Current product" />
            </Box>
          )
        }
      />
    </Menu.Item>
  );
}

/**
 * Product dropdown: reachable products with their pitch, grouped by whose work they hold where
 * the organization's Dashboards is on.
 */
export function ProductSwitcherMenu({ activeProductId }: { activeProductId: ProductId }) {
  const host = useNavigationHost();
  const { reachableProducts } = useReachableProducts();
  const homeOf = useProductHome();
  const isGrouped = useHasOrganizationLibrary();

  const active = productById(activeProductId);
  const ActiveIcon = active.icon;
  const options = PRODUCTS.filter(
    (product) => product.id === activeProductId || reachableProducts.includes(product.id),
  );

  const openProduct = (product: ProductDefinition) => {
    if (product.id === activeProductId) return;
    const home = homeOf(product);
    if (!home) return;
    // Choosing Dashboards means its own sidebar, whatever page the reader left.
    if (product.id === "dashboards")
      writeDashboardsSidebarHint({ hint: "dashboards", projectId: host.project()?.id });
    host.navigate(home);
  };

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button {...productPillStyle} aria-label="Switch product" data-tour="product-switcher">
          <ActiveIcon size={14} color="var(--chakra-colors-fg-muted)" />
          <Text truncate>{active.label}</Text>
          <ChevronsUpDown size={13} color="var(--chakra-colors-fg-subtle)" />
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Content minWidth="280px" maxWidth={isGrouped ? "320px" : void 0} padding={1.5}>
          {(isGrouped ? MENU_GROUPS : ONE_LIST).map((group) => {
            const products = options.filter(group.has);
            if (products.length === 0) return null;
            const items = products.map((product) => (
              <ProductItem
                key={product.id}
                product={product}
                isActive={product.id === activeProductId}
                isOpenable={homeOf(product) !== null}
                onOpen={() => openProduct(product)}
              />
            ));
            const title = group.title?.({ organizationName: host.organization()?.name });
            // An item group with no title is announced as a group with no name.
            if (!title) return <Fragment key={group.id}>{items}</Fragment>;
            return (
              <Menu.ItemGroup
                key={group.id}
                title={title}
                data-testid={`product-switcher-group-${group.id}`}
              >
                {items}
              </Menu.ItemGroup>
            );
          })}
          {/* The operator console, for operators only: not a product, so it sits apart. */}
          {host.opsAccess().hasAccess ? (
            <>
              <Menu.Separator />
              <Menu.Item
                value="admin"
                data-testid="product-switcher-admin"
                onClick={() => host.navigate(OPERATIONS_CONSOLE.href)}
                paddingY={2}
                borderRadius="lg"
              >
                <SwitcherEntry {...OPERATIONS_CONSOLE} />
              </Menu.Item>
            </>
          ) : null}
        </Menu.Content>
      </Portal>
    </Menu.Root>
  );
}
