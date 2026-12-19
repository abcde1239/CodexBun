// Fixed replay for transport acceptance, not a real engine or an automatically shared project.
import { createMobilePublisher } from "../../src/host/app/mobile/mobilePublisher.ts";
const project = process.cwd();
const publisher = createMobilePublisher({
  ...process.env,
  MOBILE_PROJECT: project,
  MOBILE_TASK_ALIAS: "演示回合（回放）",
  MOBILE_DEVICE_ALIAS: "演示主机",
});
if (!publisher) throw new Error("Set MOBILE_SERVER_URL and MOBILE_HOST_TOKEN first.");
const owner = { threadId: "replay-thread", turnId: "replay-turn" };
const approval = { ...owner, itemId: "demo", approvalKey: "demo" };
const send = (event: Parameters<typeof publisher.observe>[0]["event"]) =>
  publisher.observe({ workspacePath: project, requestId: "replay", event });
try {
  send({ type: "turn", ...owner });
  await Bun.sleep(4000);
  send({ type: "fileApprovalRequested", ...approval, changes: [], reason: null });
  await Bun.sleep(4000);
  send({ type: "fileApprovalClosed", ...approval });
  await Bun.sleep(4000);
  send({ type: "completed", ...owner });
  await Bun.sleep(5000);
} finally {
  publisher.close();
}
