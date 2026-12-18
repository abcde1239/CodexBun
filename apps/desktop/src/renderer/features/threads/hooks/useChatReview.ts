import { useLayoutEffect, useRef, useState } from "react";
import type { DetachedReviewReceipt, ReviewTarget } from "@shared/composer/composerModel";
import { isCodexThreadId } from "@shared/conversation/codexThreadId";
import { startDetachedReview } from "@renderer/services/conversations/detachedReview";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { useProjectReviewSettings } from "./useProjectReviewSettings";

type Options = {
  workspacePath: string;
  expectedThreadId?: string | null;
  routeId?: number;
  foreground: boolean;
  registeredProject: boolean;
  navigationPending: boolean;
  composerDisabled: boolean;
  clearDraft: () => void;
};

export function useChatReview({
  workspacePath,
  expectedThreadId,
  routeId,
  foreground,
  registeredProject,
  navigationPending,
  composerDisabled,
  clearDraft,
}: Options) {
  const [reviewLaunch, setReviewLaunch] = useState<
    { kind: "starting" } | { kind: "started"; receipt: DetachedReviewReceipt } | { kind: "error" }
  >();
  const reviewSettings = useProjectReviewSettings(
    isDesktop && foreground && registeredProject && !navigationPending ? workspacePath : undefined,
  )?.settings;
  const reviewEnabled = !isDesktop || reviewSettings?.reviewEnabled === true;
  const reviewScope = JSON.stringify([workspacePath, expectedThreadId, routeId]);
  const [preparedReview, setPreparedReview] = useState<{ scope: string; target: ReviewTarget }>();
  const reviewTarget = preparedReview?.scope === reviewScope ? preparedReview.target : undefined;
  const reviewEpoch = useRef(0);
  const reviewStarting = useRef(false);
  useLayoutEffect(() => {
    setPreparedReview(undefined);
    setReviewLaunch(undefined);
    reviewStarting.current = false;
    return () => {
      reviewEpoch.current++;
    };
  }, [reviewScope, foreground, navigationPending]);
  async function launchDetachedReview(target: ReviewTarget) {
    if (
      !reviewEnabled ||
      reviewStarting.current ||
      expectedThreadId === undefined ||
      composerDisabled
    )
      return;
    const epoch = reviewEpoch.current;
    reviewStarting.current = true;
    setReviewLaunch({ kind: "starting" });
    clearDraft();
    try {
      const receipt = await startDetachedReview({
        workspacePath,
        originThreadId: expectedThreadId,
        target,
      });
      if (
        receipt.workspacePath !== workspacePath ||
        receipt.originThreadId !== expectedThreadId ||
        !isCodexThreadId(receipt.reviewThreadId) ||
        receipt.reviewThreadId === expectedThreadId ||
        !receipt.requestId ||
        !receipt.turnId
      )
        throw new Error("Mismatched independent review receipt");
      if (reviewEpoch.current === epoch) setReviewLaunch({ kind: "started", receipt });
    } catch {
      if (reviewEpoch.current === epoch) setReviewLaunch({ kind: "error" });
    } finally {
      if (reviewEpoch.current === epoch) reviewStarting.current = false;
    }
  }
  return {
    reviewLaunch,
    reviewSettings,
    reviewEnabled,
    reviewScope,
    reviewTarget,
    prepareReview: (target?: ReviewTarget) =>
      setPreparedReview(target && { scope: reviewScope, target }),
    launchDetachedReview,
  };
}
