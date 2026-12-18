import type {
  ProjectReviewSettings,
  ReviewSettingChange,
  ReviewSymbolRequest,
} from "@shared/workspace/projectReview";
import { getDesktopRpc } from "../platform/electrobun";

const changed = new EventTarget();

export async function changeReviewSetting(input: ReviewSettingChange) {
  const settings = await (await getDesktopRpc()).request.setProjectReviewSetting(input);
  changed.dispatchEvent(new CustomEvent("change", { detail: settings }));
}

export async function navigateReviewSymbol(input: ReviewSymbolRequest) {
  return (await getDesktopRpc()).request.navigateReviewSymbol(input, { maxRequestTime: 60_000 });
}

export async function readProjectReviewSettings(workspacePath: string) {
  return (await getDesktopRpc()).request.getProjectReviewSettings({ workspacePath });
}

export function subscribeProjectReviewSettings(
  listener: (settings: ProjectReviewSettings) => void,
) {
  const update = (event: Event) => listener((event as CustomEvent<ProjectReviewSettings>).detail);
  changed.addEventListener("change", update);
  return () => changed.removeEventListener("change", update);
}
