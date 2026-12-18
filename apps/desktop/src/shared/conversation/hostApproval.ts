export type ApprovalRoute = { workspacePath: string; threadId: string };
export type HostApproval = {
  type: "hostApproval";
  id: string;
  title: string;
  details: string;
  allowSession: boolean;
  route?: ApprovalRoute;
};
export type HostChoice = "once" | "session" | "deny";
