import { Card } from "@langwatch/design-system/card";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { ListTable } from "@langwatch/design-system/list-table";
import { Heading, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type { GatewayLangWatchModelsUsage } from "@langwatch/gateway-contract";
import { findLangWatchHostedModel } from "@langwatch/model-provider-contract";

import { hostedModelLabel } from "../../model/hosted-model-look.ts";
import { callsText, usdAmountText, volumeText } from "../../model/usage-figures.ts";
import { HostedModelIcon } from "../elements/hosted-model-icon.tsx";

/** Spend by model, then by project: the same total cut two ways. */
export function ModelsUsageTables({ usage }: { usage: GatewayLangWatchModelsUsage }) {
  return (
    <VStack align="stretch" gap={6}>
      <VStack align="stretch" gap={2}>
        <Heading textStyle="cardTitle">By model</Heading>
        <Card variant="showcase" padding="none">
          <ListTable variant="embedded" scroll="x" scrollLabel="Usage by model">
            <ListTable.Header>
              <ListTable.Row>
                <ListTable.ColumnHeader>Model</ListTable.ColumnHeader>
                <ListTable.ColumnHeader align="end">Calls</ListTable.ColumnHeader>
                <ListTable.ColumnHeader align="end">USD</ListTable.ColumnHeader>
              </ListTable.Row>
            </ListTable.Header>
            <ListTable.Body>
              {usage.byModel.map((row) => {
                const model = findLangWatchHostedModel(row.model);
                return (
                  <ListTable.Row key={`${row.model}/${row.volume.unit}`}>
                    <ListTable.Cell>
                      <HStack gap={2}>
                        {model && <HostedModelIcon model={model} />}
                        <VStack align="start" gap={0}>
                          <Text fontSize="sm">{hostedModelLabel({ id: row.model })}</Text>
                          <InlineCode>{row.model}</InlineCode>
                          <Text fontSize="xs" color="fg.muted">
                            {volumeText({ volume: row.volume })}
                          </Text>
                        </VStack>
                      </HStack>
                    </ListTable.Cell>
                    <ListTable.Cell align="end">{callsText({ calls: row.calls })}</ListTable.Cell>
                    <ListTable.Cell align="end">
                      {usdAmountText({ usd: Number(row.usd) })}
                    </ListTable.Cell>
                  </ListTable.Row>
                );
              })}
            </ListTable.Body>
          </ListTable>
        </Card>
      </VStack>
      <VStack align="stretch" gap={2}>
        <Heading textStyle="cardTitle">By project</Heading>
        <Card variant="showcase" padding="none">
          <ListTable variant="embedded" scroll="x" scrollLabel="Usage by project">
            <ListTable.Header>
              <ListTable.Row>
                <ListTable.ColumnHeader>Project</ListTable.ColumnHeader>
                <ListTable.ColumnHeader align="end">Calls</ListTable.ColumnHeader>
                <ListTable.ColumnHeader align="end">USD</ListTable.ColumnHeader>
              </ListTable.Row>
            </ListTable.Header>
            <ListTable.Body>
              {usage.byProject.map((row) => (
                <ListTable.Row key={row.projectId}>
                  <ListTable.Cell>
                    <Text overflowWrap="anywhere">{row.name}</Text>
                  </ListTable.Cell>
                  <ListTable.Cell align="end">{callsText({ calls: row.calls })}</ListTable.Cell>
                  <ListTable.Cell align="end">
                    {usdAmountText({ usd: Number(row.usd) })}
                  </ListTable.Cell>
                </ListTable.Row>
              ))}
            </ListTable.Body>
          </ListTable>
        </Card>
      </VStack>
    </VStack>
  );
}
