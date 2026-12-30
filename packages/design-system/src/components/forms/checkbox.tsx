import {
  Checkbox as ChakraCheckbox,
  CheckboxGroup as ChakraCheckboxGroup,
  type CheckboxGroupProps,
} from "@chakra-ui/react";
import * as React from "react";

export interface CheckboxProps extends ChakraCheckbox.RootProps {
  icon?: React.ReactNode;
  inputProps?: React.InputHTMLAttributes<HTMLInputElement>;
  rootRef?: React.Ref<HTMLLabelElement>;
}

export const Checkbox = React.forwardRef<
  HTMLInputElement,
  Omit<CheckboxProps, "onChange"> & {
    onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void;
  }
>(function Checkbox(props, ref) {
  const { icon, children, inputProps, rootRef, onChange, ...rest } = props;
  return (
    <ChakraCheckbox.Root ref={rootRef} {...rest}>
      <ChakraCheckbox.HiddenInput
        ref={ref}
        {...inputProps}
        onChange={(event) => {
          inputProps?.onChange?.(event);
          onChange?.(event);
        }}
      />
      <ChakraCheckbox.Control borderColor={!rest.checked ? rest.borderColor : undefined}>
        {icon ?? <ChakraCheckbox.Indicator />}
      </ChakraCheckbox.Control>
      {children != null && <ChakraCheckbox.Label minWidth={0}>{children}</ChakraCheckbox.Label>}
    </ChakraCheckbox.Root>
  );
});

export const CheckboxGroup = React.forwardRef<HTMLDivElement, CheckboxGroupProps>(
  function CheckboxGroup(props, ref) {
    const { children, ...rest } = props;
    return (
      <ChakraCheckboxGroup ref={ref} {...rest}>
        {children}
      </ChakraCheckboxGroup>
    );
  },
);

export { Checkbox as RawCheckbox } from "@chakra-ui/react";
