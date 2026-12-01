import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { StaffAccessModule } from "../app/staff-access.app.ts";
import type { StaffAccessRepositories } from "../repositories/staff-access.repositories.ts";
import {
  RecordStaffAccessRequestChangedCommand,
  type RecordStaffAccessRequestChangedCommandData,
  STAFF_ACCESS_REQUEST_AGGREGATE_TYPE,
  STAFF_ACCESS_REQUEST_PIPELINE_NAME,
  type StaffAccessRequestChangedEvent,
  staffAccessRequestChangedEventSchema,
} from "./staff-access-request.commands.ts";

export type StaffAccessRequestPipeline = StaticPipelineDefinition<
  StaffAccessRequestChangedEvent,
  Record<string, Projection>,
  { name: "recordRequestChanged"; payload: RecordStaffAccessRequestChangedCommandData }
>;

/** The api records a request's steps; the framework hints its owner's open agents page (§10). */
export function buildStaffAccessRequestPipeline(): StaffAccessRequestPipeline {
  return definePipeline({
    name: STAFF_ACCESS_REQUEST_PIPELINE_NAME,
    aggregate: defineAggregate({ type: STAFF_ACCESS_REQUEST_AGGREGATE_TYPE }),
  })
    .withEvents([staffAccessRequestChangedEventSchema])
    .withCommand("recordRequestChanged", RecordStaffAccessRequestChangedCommand)
    .build();
}

export const staffAccessRequestEventing = defineEventingModule({
  pipeline: STAFF_ACCESS_REQUEST_PIPELINE_NAME,
  build: (_setup: EventingSetup<StaffAccessRepositories, StaffAccessModule>) =>
    buildStaffAccessRequestPipeline(),
  connect: ({ app, commands }) => app.connectRequestFacts(commands),
});
