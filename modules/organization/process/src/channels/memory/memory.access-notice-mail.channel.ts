import type {
  SeatRequestAnsweredProps,
  SeatRequestProps,
  TeamAccessRequestProps,
} from "@langwatch/mail";

import { AccessNoticeMailChannel, type IdpRefusedMail } from "../access-notice-mail.channel.ts";

type Envelope = Readonly<{ idempotencyKey: string }>;

/** Records each access notice mail it is handed and sends nothing. */
export class MemoryAccessNoticeMailChannel extends AccessNoticeMailChannel {
  static create(): MemoryAccessNoticeMailChannel {
    return new MemoryAccessNoticeMailChannel();
  }

  readonly seatRequests: (SeatRequestProps & Envelope)[] = [];
  readonly idpRefusals: (IdpRefusedMail & Envelope)[] = [];
  readonly answers: (SeatRequestAnsweredProps & Envelope)[] = [];
  readonly teamAccessRequests: (TeamAccessRequestProps & Envelope)[] = [];
  /** Set to make every answer mail fail, as a mail gateway that is down would. */
  failAnswers = false;
  /** Set to make every team access mail fail. */
  failTeamAccessRequests = false;

  private constructor() {
    super();
  }

  async sendSeatRequest(input: SeatRequestProps & Envelope): Promise<void> {
    this.seatRequests.push(input);
  }

  async sendIdpRefused(input: IdpRefusedMail & Envelope): Promise<void> {
    this.idpRefusals.push(input);
  }

  async sendSeatRequestAnswered(input: SeatRequestAnsweredProps & Envelope): Promise<void> {
    if (this.failAnswers) throw new Error("mail is down");
    this.answers.push(input);
  }

  async sendTeamAccessRequest(input: TeamAccessRequestProps & Envelope): Promise<void> {
    if (this.failTeamAccessRequests) throw new Error("mail is down");
    this.teamAccessRequests.push(input);
  }
}
