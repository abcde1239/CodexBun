import { messages } from "../locale";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { ContextActionMenuAnchor } from "@renderer/features/app/components/menus/ContextActionMenu";
import type { MenuAction } from "@renderer/features/app/components/menus/ActionMenuItems";
import { useRememberSites } from "@renderer/features/settings/preferences/browserPreferences";
import { createRequestId } from "@renderer/services/conversations/requestId";
import { sendBrowserTab } from "@renderer/services/projectTools/browserTab";
import { parseBrowserAddress } from "@shared/computer/browserTab";
import type { BrowserTab } from "../components/TabStrip";

type BlankTab = `blank-${number}`;
type Options = {
  visible: boolean;
  openTab: (tab: BrowserTab, replaceBlank?: BlankTab, after?: BrowserTab) => void;
  newBlank: (after?: BrowserTab) => void;
};

export function useProjectBrowserTabs({ visible, openTab, newBlank }: Options) {
  const [browsers, setBrowsers] = useState<
    Partial<
      Record<
        BrowserTab,
        {
          initialUrl: string;
          url: string;
          name?: string;
          remember: boolean;
          session?: string | null;
        }
      >
    >
  >({});
  const [browserMenu, setBrowserMenu] = useState<{
    tab: BrowserTab;
    anchor: ContextActionMenuAnchor;
  }>();
  const [renameBrowser, setRenameBrowser] = useState<{
    tab: BrowserTab;
    anchor: ContextActionMenuAnchor;
  }>();
  const [browserFeedback, setBrowserFeedback] = useState<{ error: string } | { copied: true }>();
  useEffect(() => {
    if (!browserFeedback || !("copied" in browserFeedback)) return;
    const timeout = window.setTimeout(() => setBrowserFeedback(undefined), 1500);
    return () => window.clearTimeout(timeout);
  }, [browserFeedback]);
  const rememberSites = useRememberSites().value === "on";
  const dismissBrowserMenu = useCallback(() => setBrowserMenu(undefined), []);
  const openBrowser = useCallback(
    (url: string, remember: boolean, blank?: BlankTab, after?: BrowserTab) => {
      const link = parseBrowserAddress(url);
      if (!link) return;
      const tab: BrowserTab = `browser:${createRequestId()}`;
      setBrowsers((all) => ({ ...all, [tab]: { initialUrl: link.url, url: link.url, remember } }));
      openTab(tab, blank, after);
    },
    [openTab],
  );
  useLayoutEffect(() => {
    if (visible) return;
    dismissBrowserMenu();
    setRenameBrowser(undefined);
  }, [visible, dismissBrowserMenu]);

  function updateBrowser(
    tab: BrowserTab,
    update: { url?: string; session?: string | null; name?: string },
  ) {
    setBrowsers((all) => {
      const current = all[tab];
      if (
        !current ||
        Object.entries(update).every(
          ([key, value]) => current[key as keyof typeof update] === value,
        )
      )
        return all;
      return { ...all, [tab]: { ...current, ...update } };
    });
  }

  function browserMenuItems(tab: BrowserTab, anchor: ContextActionMenuAnchor): MenuAction[] {
    const browser = browsers[tab]!;
    function command(action: "reload" | "external", failure: string) {
      if (!browser.session) return;
      setBrowserFeedback(undefined);
      void sendBrowserTab({ key: browser.session, action }).catch(() =>
        setBrowserFeedback({ error: failure }),
      );
    }
    const unavailable = browser.session ? undefined : messages.pageNotOpen;
    return [
      { action: "add", label: messages.newTabRight, run: () => newBlank(tab) },
      {
        action: "duplicate",
        glyph: "copy",
        label: messages.duplicateTab,
        run: () => openBrowser(browser.url, rememberSites, undefined, tab),
      },
      {
        action: "reload",
        separator: true,
        label: messages.reload,
        blocked: unavailable,
        run: () => command("reload", messages.reloadFailed),
      },
      {
        action: "link",
        label: messages.copyUrl,
        run: () => {
          setBrowserFeedback(undefined);
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(browser.url))
            .then(
              () => setBrowserFeedback({ copied: true }),
              () => setBrowserFeedback({ error: messages.copyUrlFailed }),
            );
        },
      },
      {
        action: "external",
        glyph: "window",
        label: messages.openInDefaultBrowser,
        blocked: unavailable,
        run: () => command("external", messages.externalOpenFailed),
      },
      {
        action: "rename",
        separator: true,
        label: messages.renameTab,
        run: () => setRenameBrowser({ tab, anchor }),
      },
    ];
  }

  function forgetBrowser(tab: BrowserTab) {
    setBrowsers((all) => {
      const copy = { ...all };
      delete copy[tab];
      return copy;
    });
  }
  return {
    browsers,
    browserMenu,
    setBrowserMenu,
    renameBrowser,
    setRenameBrowser,
    browserFeedback,
    dismissBrowserMenu,
    openBrowser,
    updateBrowser,
    browserMenuItems,
    forgetBrowser,
  };
}
