import { Card } from "@langwatch/design-system/card";
import { InlineCode } from "@langwatch/design-system/inline-code";
import {
  Alert,
  Button,
  createListCollection,
  Field,
  HStack,
  Input,
  VStack,
} from "@langwatch/design-system/primitives";
import { Select } from "@langwatch/design-system/select";
import { toaster } from "@langwatch/design-system/toaster";
import { useMemo, useState } from "react";

import { showErrorToast } from "../../../../behavior/errors/logic/show-error-toast.ts";
import { traceRemovalApi } from "../../behavior/trace-removal-api.ts";
import { BILLING_LINE_MANY, requestRecordedToast } from "../../model/removal-copy.ts";
import { EraseTracesDialog } from "../blocks/erase-traces-dialog.tsx";
import { PersonSearchResult } from "../blocks/person-search-result.tsx";

const FIND_BY = createListCollection({ items: [{ label: "User ID", value: "user_id" }] });

/**
 * Find a person's traces by the user ID the app sends, see how many and where, then file one
 * erasure request for all of them. Projects default to every project in the organization.
 */
export function PersonErasureCard({
  organizationId,
  projects,
}: {
  organizationId: string;
  projects: { id: string; name: string }[];
}) {
  const [value, setValue] = useState("");
  const [searched, setSearched] = useState<string | null>(null);
  const [pickedProjectIds, setPickedProjectIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const removalUtils = traceRemovalApi.useUtils();

  const found = traceRemovalApi.traceRemoval.findTracesByUser.useQuery(
    { organizationId, userId: searched ?? "" },
    { enabled: searched !== null },
  );
  const request = traceRemovalApi.traceRemoval.requestUserErasure.useMutation();

  const projectCollection = useMemo(
    () =>
      createListCollection({
        items: projects.map((project) => ({ label: project.name, value: project.id })),
      }),
    [projects],
  );
  const narrowed = pickedProjectIds.length > 0;
  const inScope = (projectId: string) => !narrowed || pickedProjectIds.includes(projectId);
  const resultProjects = (found.data?.projects ?? []).filter((project) =>
    inScope(project.projectId),
  );
  const total = resultProjects.reduce((sum, project) => sum + project.count, 0);
  const withTraces = resultProjects.filter((project) => project.count > 0);

  const find = () => {
    const userId = value.trim();
    if (!userId) return;
    if (userId === searched) void found.refetch();
    setSearched(userId);
  };

  const erase = ({ reference }: { reference: string }) => {
    if (!searched) return;
    request.mutate(
      {
        organizationId,
        userId: searched,
        projectIds: narrowed ? pickedProjectIds : undefined,
        reference: reference.trim() || undefined,
      },
      {
        onSuccess: (answer) => {
          void removalUtils.traceRemoval.listErasureRequests.invalidate();
          setConfirming(false);
          setSearched(null);
          setValue("");
          toaster.create({
            type: "success",
            ...requestRecordedToast({ count: answer.traceCount }),
          });
        },
        onError: (error) =>
          showErrorToast({ error, fallbackTitle: "Couldn't file the erasure request" }),
      },
    );
  };

  return (
    <Card
      title="Delete a person's data"
      description="Find their traces by the ID your app sends on each trace."
    >
      <VStack align="stretch" gap={4}>
        <HStack
          as="form"
          align="end"
          gap={3}
          flexWrap="wrap"
          onSubmit={(event) => {
            event.preventDefault();
            find();
          }}
        >
          <Field.Root width="160px">
            <Field.Label textStyle="sm">Find by</Field.Label>
            <Select.Root collection={FIND_BY} value={["user_id"]} size="sm">
              <Select.Trigger>
                <Select.ValueText />
              </Select.Trigger>
              <Select.Content>
                {FIND_BY.items.map((item) => (
                  <Select.Item key={item.value} item={item}>
                    {item.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </Field.Root>
          <Field.Root flex={1} minWidth="200px">
            <Field.Label textStyle="sm">Value</Field.Label>
            <Input
              size="sm"
              value={value}
              placeholder="e.g. cust_8812"
              autoComplete="off"
              onChange={(event) => setValue(event.target.value)}
            />
          </Field.Root>
          <Field.Root width="200px">
            <Field.Label textStyle="sm">Projects</Field.Label>
            <Select.Root
              collection={projectCollection}
              multiple
              size="sm"
              value={pickedProjectIds}
              onValueChange={(next) => setPickedProjectIds(next.value)}
            >
              <Select.Trigger aria-label="Projects">
                <Select.ValueText placeholder={`All projects (${projects.length})`}>
                  {(items) =>
                    items.length === 1
                      ? items[0]?.label
                      : `${items.length} of ${projects.length} projects`
                  }
                </Select.ValueText>
              </Select.Trigger>
              <Select.Content>
                {projectCollection.items.map((item) => (
                  <Select.Item key={item.value} item={item}>
                    {item.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </Field.Root>
          <Button type="submit" size="sm" disabled={!value.trim()} loading={found.isFetching}>
            Find traces
          </Button>
        </HStack>
        {found.isError && (
          <Alert.Root status="error" size="sm">
            <Alert.Indicator />
            <Alert.Title>Couldn't search these traces</Alert.Title>
            <Button size="xs" variant="outline" onClick={() => void found.refetch()}>
              Retry
            </Button>
          </Alert.Root>
        )}
        {searched !== null && found.data && (
          <PersonSearchResult
            userId={searched}
            total={total}
            firstOccurredAt={found.data.firstOccurredAt}
            lastOccurredAt={found.data.lastOccurredAt}
            projects={resultProjects}
            onErase={() => setConfirming(true)}
          />
        )}
      </VStack>
      {searched !== null && (
        <EraseTracesDialog
          open={confirming}
          title={`Delete ${total.toLocaleString("en-US")} ${total === 1 ? "trace" : "traces"} forever (GDPR)?`}
          lead={
            <>
              Every trace with User ID <InlineCode>{searched}</InlineCode> in{" "}
              {withTraces.map((project) => project.projectName).join(" and ")} disappears from every
              view and export now. Then we erase them from storage.
            </>
          }
          billingLine={BILLING_LINE_MANY}
          confirmationWord={searched}
          loading={request.isPending}
          onClose={() => setConfirming(false)}
          onConfirm={erase}
        />
      )}
    </Card>
  );
}
