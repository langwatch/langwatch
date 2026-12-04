import type { StaffAccessRepositories } from "../staff-access.repositories.ts";
import { MemoryStaffAccessApprovalPasskeyRepository } from "./memory.staff-access-approval-passkey.repository.ts";
import { MemoryStaffAccessChallengeRepository } from "./memory.staff-access-challenge.repository.ts";
import { MemoryStaffAccessCopyLedgerRepository } from "./memory.staff-access-copy-ledger.repository.ts";
import { MemoryStaffAccessEventRepository } from "./memory.staff-access-event.repository.ts";
import { MemoryStaffAccessRequestRepository } from "./memory.staff-access-request.repository.ts";
import { MemoryStaffAccessRequesterRepository } from "./memory.staff-access-requester.repository.ts";

export class MemoryStaffAccessRepositories {
  static readonly requires = [] as const;

  static create(): StaffAccessRepositories {
    const approvalPasskeys = MemoryStaffAccessApprovalPasskeyRepository.create();
    return {
      requesters: MemoryStaffAccessRequesterRepository.create(),
      challenges: MemoryStaffAccessChallengeRepository.create(),
      approvalPasskeys,
      requests: MemoryStaffAccessRequestRepository.create({ approvalPasskeys }),
      events: MemoryStaffAccessEventRepository.create(),
      copyLedger: MemoryStaffAccessCopyLedgerRepository.create(),
    };
  }
}
