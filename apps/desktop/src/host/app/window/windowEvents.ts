import type { DesktopCatalogChanged } from "@shared/desktopRpc.ts";
import type { ProviderChange } from "@shared/settings/providerSettings.ts";
import { invalidateUserComposerInventory } from "../../codex/resources/composerResources.ts";
import type { DetachedReviewEvent } from "../../workspace/reviews/detachedReviews.ts";

type WindowView = {
  provider: (event: ProviderChange) => void;
  catalog: (event: DesktopCatalogChanged) => void;
  review: (event: DetachedReviewEvent) => void;
  resources: () => void;
  scopedComputer: (enabled: boolean) => void;
};

const views = new Set<WindowView>();

export function registerWindowView(view: WindowView) {
  views.add(view);
  return () => {
    views.delete(view);
  };
}

export function publishResources(except?: WindowView["resources"]) {
  invalidateUserComposerInventory();
  for (const view of views) {
    if (view.resources === except) continue;
    try {
      view.resources();
    } catch {
      /* A window may have just closed. */
    }
  }
}

export function publishProvider(event: ProviderChange, except: WindowView["provider"]) {
  for (const view of views) {
    if (view.provider === except) continue;
    try {
      view.provider(event);
    } catch {
      /* A window may have just closed. */
    }
  }
}

export function publishScopedComputer(enabled: boolean) {
  for (const view of views) {
    try {
      view.scopedComputer(enabled);
    } catch {
      /* A window may have just closed. */
    }
  }
}

export function publishCatalog(event: DesktopCatalogChanged) {
  for (const view of views) {
    try {
      view.catalog(event);
    } catch (error) {
      console.warn("Could not notify a desktop catalog view", error);
    }
  }
}

export function publishReview(event: DetachedReviewEvent) {
  for (const view of views) {
    try {
      view.review(event);
    } catch (error) {
      console.warn("Could not update review window", error);
    }
  }
}
