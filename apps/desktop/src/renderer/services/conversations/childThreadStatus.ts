import type {
  ChildTasksRequest,
  StopChildTaskRequest,
} from "@shared/conversation/childThreadStatus";
import { getDesktopRpc } from "../platform/electrobun";

export async function getChildTasks(request: ChildTasksRequest) {
  return (await getDesktopRpc()).request.getChildTasks(request, { maxRequestTime: 12000 });
}
export async function stopChildTask(request: StopChildTaskRequest) {
  return (await getDesktopRpc()).request.stopChildTask(request, { maxRequestTime: 12000 });
}
