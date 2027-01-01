"use client";

import { AbsoluteCenter, Menu as ChakraMenu, Portal } from "@chakra-ui/react";
import { Check, ChevronRight } from "lucide-react";
import * as React from "react";

import { OverlayDepthContext, useOverlayZIndex } from "../../overlays/depth.ts";
import { useOverlayPortalTarget } from "../../overlays/portal-target.ts";

interface MenuContentProps extends ChakraMenu.ContentProps {
  portalled?: boolean;
  portalRef?: React.RefObject<HTMLElement | null>;
}

export const MenuContent = React.forwardRef<HTMLDivElement, MenuContentProps>(
  function MenuContent(props, ref) {
    const { portalled = true, portalRef, ...rest } = props;
    const { zIndex, depth } = useOverlayZIndex();
    const overlayTarget = useOverlayPortalTarget();
    return (
      <Portal disabled={!portalled} container={portalRef ?? overlayTarget}>
        <ChakraMenu.Positioner
          ref={(node: HTMLElement | null) => {
            if (node) {
              // Zag.js sets --z-index inline based on layer stack order, which
              // can place menus behind dialogs. Force it higher. See #2519.
              node.style.setProperty("z-index", zIndex, "important");
            }
          }}
        >
          <OverlayDepthContext.Provider value={depth}>
            <ChakraMenu.Content ref={ref} borderRadius="lg" background="bg.overlay" {...rest} />
          </OverlayDepthContext.Provider>
        </ChakraMenu.Positioner>
      </Portal>
    );
  },
);

export const MenuArrow = React.forwardRef<HTMLDivElement, ChakraMenu.ArrowProps>(
  function MenuArrow(props, ref) {
    return (
      <ChakraMenu.Arrow ref={ref} {...props}>
        <ChakraMenu.ArrowTip />
      </ChakraMenu.Arrow>
    );
  },
);

export const MenuCheckboxItem = React.forwardRef<HTMLDivElement, ChakraMenu.CheckboxItemProps>(
  function MenuCheckboxItem(props, ref) {
    return (
      <ChakraMenu.CheckboxItem ps="8" ref={ref} {...props}>
        <AbsoluteCenter axis="horizontal" insetStart="4" asChild>
          <ChakraMenu.ItemIndicator>
            <Check size={14} aria-hidden="true" />
          </ChakraMenu.ItemIndicator>
        </AbsoluteCenter>
        {props.children}
      </ChakraMenu.CheckboxItem>
    );
  },
);

export const MenuRadioItem = React.forwardRef<HTMLDivElement, ChakraMenu.RadioItemProps>(
  function MenuRadioItem(props, ref) {
    const { children, ...rest } = props;
    return (
      <ChakraMenu.RadioItem ps="8" ref={ref} {...rest}>
        <AbsoluteCenter axis="horizontal" insetStart="4" asChild>
          <ChakraMenu.ItemIndicator>
            <Check size={14} aria-hidden="true" />
          </ChakraMenu.ItemIndicator>
        </AbsoluteCenter>
        <ChakraMenu.ItemText>{children}</ChakraMenu.ItemText>
      </ChakraMenu.RadioItem>
    );
  },
);

export const MenuItemGroup = React.forwardRef<HTMLDivElement, ChakraMenu.ItemGroupProps>(
  function MenuItemGroup(props, ref) {
    const { title, children, ...rest } = props;
    return (
      <ChakraMenu.ItemGroup ref={ref} {...rest}>
        {title && <ChakraMenu.ItemGroupLabel userSelect="none">{title}</ChakraMenu.ItemGroupLabel>}
        {children}
      </ChakraMenu.ItemGroup>
    );
  },
);

export interface MenuTriggerItemProps extends ChakraMenu.ItemProps {
  startIcon?: React.ReactNode;
}

export const MenuTriggerItem = React.forwardRef<HTMLDivElement, MenuTriggerItemProps>(
  function MenuTriggerItem(props, ref) {
    const { startIcon, children, ...rest } = props;
    return (
      <ChakraMenu.TriggerItem ref={ref} {...rest}>
        {startIcon}
        {children}
        <ChevronRight size={14} aria-hidden="true" style={{ marginInlineStart: "auto" }} />
      </ChakraMenu.TriggerItem>
    );
  },
);

export const MenuRadioItemGroup = React.forwardRef<HTMLDivElement, ChakraMenu.RadioItemGroupProps>(
  function MenuRadioItemGroup(props, ref) {
    const { title, children, ...rest } = props;
    return (
      <ChakraMenu.RadioItemGroup ref={ref} {...rest}>
        {title && <ChakraMenu.ItemGroupLabel userSelect="none">{title}</ChakraMenu.ItemGroupLabel>}
        {children}
      </ChakraMenu.RadioItemGroup>
    );
  },
);
export const MenuContextTrigger = ChakraMenu.ContextTrigger;
export const MenuRoot = ChakraMenu.Root;
export const MenuSeparator = ChakraMenu.Separator;

export const MenuItem = ChakraMenu.Item;
export const MenuItemText = ChakraMenu.ItemText;
export const MenuItemCommand = ChakraMenu.ItemCommand;

export const MenuTrigger = React.forwardRef<HTMLButtonElement, ChakraMenu.TriggerProps>(
  function MenuTrigger(props, ref) {
    return <ChakraMenu.Trigger ref={ref} cursor="pointer" {...props} />;
  },
);

export const Menu = {
  Root: MenuRoot,
  Trigger: MenuTrigger,
  TriggerItem: MenuTriggerItem,
  Content: MenuContent,
  Item: MenuItem,
  ItemText: MenuItemText,
  ItemCommand: MenuItemCommand,
  ItemGroup: MenuItemGroup,
  RadioItemGroup: MenuRadioItemGroup,
  ContextTrigger: MenuContextTrigger,
  Separator: MenuSeparator,
  CheckboxItem: MenuCheckboxItem,
  RadioItem: MenuRadioItem,
};

export { Menu as RawMenu } from "@chakra-ui/react";
