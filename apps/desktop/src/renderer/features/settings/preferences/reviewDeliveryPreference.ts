import { createLocalPreference } from "./localPreference";

export const reviewDeliveryOptions = [
  { value: "inline", label: "当前会话" },
  { value: "detached", label: "独立会话" },
] as const;

export const useReviewDeliveryPreference = createLocalPreference(
  "codexBun.composer.reviewDelivery",
  ["inline", "detached"],
  "inline",
);
