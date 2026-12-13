/**
 * The Variables view: the level, the filters as chips and what the judge reads as rows, each
 * edited with the same controls as the Plain words tokens.
 */
import {
  Box,
  Button,
  Code,
  Grid,
  HStack,
  IconButton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ArrowRight, Plus, X } from "lucide-react";
import type { ReactNode } from "react";

import {
  conditionLabel,
  variableSource,
  withCondition,
  withoutCondition,
  withoutVariable,
  withVariable,
  type QueryParts,
} from "../../model/online-evaluation-query-words.ts";
import { ConditionPopover } from "./condition-popover.tsx";
import { LevelPicker } from "./level-picker.tsx";
import { VariableMenu } from "./variable-menu.tsx";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Text textStyle="sm" color="fg.muted" paddingTop={1}>
        {label}
      </Text>
      <Box minWidth={0}>{children}</Box>
    </>
  );
}

export function QueryVariablesRows({
  parts,
  isEditable,
  onChange,
}: {
  parts: QueryParts;
  isEditable: boolean;
  onChange: (parts: QueryParts) => void;
}) {
  const disabled = !isEditable;

  return (
    <Grid templateColumns="104px minmax(0, 1fr)" columnGap={3} rowGap={3} alignItems="start">
      <Row label="Level">
        <LevelPicker />
      </Row>

      <Row label="Only when">
        <HStack gap={2} flexWrap="wrap" data-testid="variables-filters">
          {parts.conditions.length === 0 && (
            <Text textStyle="sm" color="fg.subtle" paddingY={1}>
              Every trace
            </Text>
          )}
          {parts.conditions.map((condition, index) => (
            <HStack
              key={`${index}:${condition.text}`}
              gap={0}
              borderWidth="1px"
              borderColor="border"
              borderRadius="md"
              bg="bg.panel"
              data-testid={`variables-filter-${index}`}
            >
              <ConditionPopover
                condition={condition}
                disabled={disabled}
                onSave={(next) => onChange(withCondition({ parts, condition: next, index }))}
                onRemove={() => onChange(withoutCondition({ parts, index }))}
                trigger={
                  <Button
                    size="xs"
                    variant="ghost"
                    fontWeight="normal"
                    title={condition.kind === "custom" ? condition.text : undefined}
                  >
                    {conditionLabel(condition)}
                  </Button>
                }
              />
              <IconButton
                size="xs"
                variant="ghost"
                aria-label={`Remove ${conditionLabel(condition)}`}
                disabled={disabled}
                onClick={() => onChange(withoutCondition({ parts, index }))}
              >
                <X size={12} />
              </IconButton>
            </HStack>
          ))}
          <ConditionPopover
            disabled={disabled}
            onSave={(condition) => onChange(withCondition({ parts, condition }))}
            trigger={
              <Button
                size="xs"
                variant="outline"
                borderStyle="dashed"
                disabled={disabled}
                data-testid="variables-add-filter"
              >
                <Plus size={12} />
                Add filter
              </Button>
            }
          />
        </HStack>
      </Row>

      <Row label="Variables">
        <VStack align="stretch" gap={2} data-testid="variables-list">
          <Grid
            templateColumns="max-content auto minmax(0, 1fr) auto"
            columnGap={3}
            rowGap={2}
            alignItems="center"
          >
            {parts.variables.map((variable) => {
              const source = variableSource(variable);
              return (
                <Box
                  key={variable.name}
                  display="contents"
                  data-testid={`variables-row-${variable.name}`}
                >
                  <Code fontSize="xs" justifySelf="start">{`{{${variable.name}}}`}</Code>
                  <ArrowRight size={14} />
                  <HStack
                    minWidth={0}
                    gap={2}
                    borderWidth="1px"
                    borderColor="border"
                    borderRadius="md"
                    bg="bg.panel"
                    paddingX={3}
                    paddingY={1.5}
                  >
                    {source ? (
                      <>
                        <Text textStyle="sm">{source.label}</Text>
                        <Text textStyle="xs" color="fg.muted" truncate>
                          {source.detail}
                        </Text>
                      </>
                    ) : (
                      <Text textStyle="xs" fontFamily="mono" truncate title={variable.expression}>
                        {variable.expression}
                      </Text>
                    )}
                  </HStack>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    aria-label={`Remove ${variable.name}`}
                    disabled={disabled}
                    onClick={() => onChange(withoutVariable({ parts, name: variable.name }))}
                  >
                    <X size={12} />
                  </IconButton>
                </Box>
              );
            })}
          </Grid>
          <Box>
            <VariableMenu
              disabled={disabled}
              onPick={(source) => onChange(withVariable({ parts, source }))}
              trigger={
                <Button
                  size="xs"
                  variant="outline"
                  borderStyle="dashed"
                  disabled={disabled}
                  data-testid="variables-add-variable"
                >
                  <Plus size={12} />
                  Add variable
                </Button>
              }
            />
          </Box>
        </VStack>
      </Row>
    </Grid>
  );
}
