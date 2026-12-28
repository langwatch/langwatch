/** The mail sent when an automation is paused because its query reads what is hidden from it. */
export abstract class AutomationQueryRefusalNotice {
  abstract sendQueryRefusedEmail(params: {
    to: string[];
    automationName: string;
    projectName: string;
    withheld: string;
    stoppedAt: string;
    actionUrl: string;
  }): Promise<void>;
}
