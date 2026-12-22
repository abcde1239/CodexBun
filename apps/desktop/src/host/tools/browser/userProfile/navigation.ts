import { setTimeout as delay } from "node:timers/promises";
import {
  ComputerObservation,
  isComputerAuthorizationBlocked,
} from "../../../platform/toolContract.ts";
import {
  dailyChromeElementToken,
  type DailyChromeClient,
} from "../../../platform/windows/cua/cuaBrowserClient.ts";
import { dailyChromeActionRefused } from "../../../platform/windows/browser/cuaChromeLaunch.ts";
import { provesKeyNotSubmitted } from "../../../platform/windows/cua/nativeReply.ts";
import type { NavigationLedger } from "./navigationLedger.ts";
import type { ComputerApprovalGuard } from "../../../platform/computer/browserSurface.ts";
import { stopped } from "../errors.ts";
import { effectOutcome } from "../../observation/outcome.ts";
import { exactHttps, row, type DailyBrowserRequest } from "./protocol.ts";
import {
  checkedWindows,
  ids,
  key,
  projectedChromeShell,
  pageIdentity,
  rawWindow,
  readbackWindow,
  chromeInstance,
  visibleChromeInstance,
  type Window,
  type WindowPageIdentity,
} from "./windows.ts";

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const json = (value: unknown) => new ComputerObservation(JSON.stringify(value));

export const verifiedPageCaptureGuidance =
  "For a screenshot, use browser_exec with profile=user, a single capture_screenshot action, and the exact pid and window_id from this reply. If you need controls for input, use computer_use.capture on the same verified window.";
const pageVerificationGuidance =
  "Use browser_exec page_info with the exact pid and window_id to verify the selected page before requesting a screenshot. Do not submit the URL again.";

function addressToken(window: Window, state: Row) {
  const bar = projectedChromeShell(window, state)?.address;
  const token = bar?.element_token;
  if (
    !bar ||
    bar.enabled !== true ||
    bar.is_password !== false ||
    typeof token !== "string" ||
    !dailyChromeElementToken.test(token)
  )
    return;
  const revision = state.ui_tree_revision;
  return {
    value: bar.value,
    writable: Array.isArray(bar.actions) && bar.actions.includes("set_value"),
    args: {
      ...ids(window),
      element_token: token,
      ...(typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
        ? { ui_tree_revision: revision }
        : {}),
      delivery_mode: "background",
    },
  };
}

const readbackWaits = [0, 240, 550, 950, 1_500, 1_700];
const readbackLimitMs = 5_500;

// Chrome can expose its omnibox search icon as an extra UIA Document.
// Only recognize the invoke-only toolbar control, never a competing URL.
function isSearchIcon(icon: Row, page: Row) {
  const frame = icon.frame as Row | undefined;
  const top = (page.frame as Row | undefined)?.y;
  return (
    (icon.in_web_content === undefined || icon.in_web_content === false) &&
    icon.url === undefined &&
    icon.value === undefined &&
    /^(搜索图标|搜尋圖示|Search icon|検索アイコン)$/iu.test(text(icon.label)) &&
    Array.isArray(icon.actions) &&
    icon.actions.length === 1 &&
    icon.actions[0] === "invoke" &&
    typeof top === "number" &&
    Number.isFinite(top) &&
    typeof frame?.y === "number" &&
    Number.isFinite(frame.y) &&
    typeof frame.h === "number" &&
    frame.h > 0 &&
    frame.h === frame.w &&
    frame.y + frame.h <= top
  );
}

export function currentDocumentUrl(state: Row, editingAddress = false) {
  if (!Array.isArray(state.elements)) return;
  const documents: Row[] = [];
  let omniboxOpen = false;
  let outerDocumentDepth: number | undefined;
  // Chrome nests the root web document below native toolbar and tab containers.
  // An iframe or a nested accessibility document must not confirm navigation.
  for (const item of state.elements) {
    const element = row(item);
    const { depth } = element;
    if (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 0) return;
    if (outerDocumentDepth !== undefined) {
      if (depth > outerDocumentDepth) continue;
      outerDocumentDepth = undefined;
    }
    if (text(element.role).toLowerCase() !== "document") continue;
    outerDocumentDepth = depth;
    const url = element.url ?? element.value;
    // The popup and its search icon can appear in separate UIA frames.
    if (url === "chrome://omnibox-popup.top-chrome/") omniboxOpen = true;
    else documents.push(element);
  }
  if (
    (omniboxOpen || editingAddress) &&
    documents.length === 2 &&
    isSearchIcon(documents[0]!, documents[1]!)
  )
    documents.shift();
  if (documents.length !== 1) return;
  const document = documents[0]!;
  // Cua-driver on Windows can omit in_web_content even for the page root.
  // Tie that root's URL to the same snapshot's window caption before trusting it.
  if (document.in_web_content !== true) {
    if (Object.hasOwn(document, "in_web_content")) return;
    const label = text(document.label).trim();
    const caption = text(state.window_title).trim();
    if (
      !label ||
      (caption !== label &&
        ![" - ", " – ", " — "].some((separator) => caption.startsWith(label + separator)))
    )
      return;
  }
  const url = document.url ?? document.value;
  if (exactHttps(url)) return new URL(url).href;
}

/** Root URL evidence from a complete read, gated separately on native shell evidence. */
export function navigationReadback(window: Window, state: Row) {
  if (
    state.pid !== window.pid ||
    state.window_id !== window.window_id ||
    state.degraded === true ||
    dailyChromeActionRefused(state) ||
    !projectedChromeShell(window, state)
  )
    return;
  return currentDocumentUrl(state);
}

type PageReadback = { url: string; tab: string; document: string };
export type SelectedPageEvidence = PageReadback & { instance: string };

export function selectedPage(
  window: Window,
  state: Row,
  identity: WindowPageIdentity | undefined,
): PageReadback | undefined {
  const url = navigationReadback(window, state);
  const document = identity?.document;
  if (
    url &&
    identity?.pid === window.pid &&
    identity.window_id === window.window_id &&
    document &&
    exactHttps(document.url) &&
    new URL(document.url).href === url &&
    projectedChromeShell(window, state)?.selectedTab !== undefined
  )
    return { url, tab: identity.tab, document: document.id };
}

export function samePage(a: WindowPageIdentity, b: WindowPageIdentity | undefined) {
  return (
    a.pid === b?.pid &&
    a.window_id === b.window_id &&
    a.tab === b.tab &&
    (a.document && b.document
      ? a.document.id === b.document.id && a.document.url === b.document.url
      : !a.document &&
        !b.document &&
        a.contentHost !== undefined &&
        a.contentHost === b.contentHost)
  );
}

export async function openUrl(
  client: DailyChromeClient,
  request: Extract<DailyBrowserRequest, { action: "open_url" }>,
  signal: AbortSignal,
  guard: ComputerApprovalGuard,
  ledger: NavigationLedger,
  markPage: (page: SelectedPageEvidence) => void,
  waitForForegroundIdle: (signal: AbortSignal) => Promise<boolean>,
  markDispatched?: () => void,
): Promise<ComputerObservation> {
  const target = ids(request);
  const href = new URL(request.url).href;
  const skippedRead = (reason: string) =>
    request.page_info ? { page_info: { status: "skipped", reason } } : {};
  const pageRead = (observed: PageReadback | undefined) => {
    if (!request.page_info) return {};
    return observed?.url === href
      ? { page_info: { status: "completed", window: target, url: observed.url } }
      : skippedRead("page_unverified");
  };
  const selectWindow = async (windowSignal = signal) => {
    const windows = await checkedWindows(client, windowSignal, guard);
    const window = windows.find((item) => key(item) === key(target));
    if (!window) throw stopped();
    return window;
  };
  const call = async (name: string, args: Row) => {
    guard();
    const result = await client.call(name, args, markDispatched);
    guard();
    if (dailyChromeActionRefused(result)) throw stopped();
  };
  let window = await selectWindow();
  const instance = await chromeInstance(window, guard);
  const verifyOnly = instance !== undefined && ledger.has(instance, href);
  if (window.visibility !== "on_screen")
    return json({
      action: "goto_url",
      result: "window_not_ready",
      ...skippedRead("window_not_ready"),
      window: { ...target, visibility: window.visibility },
      message: verifyOnly
        ? "Chrome 窗口当前不可见或状态未确认；无法确认先前提交的结果。"
        : "Chrome 窗口当前不可见或状态未确认；未提交网址。",
      ...(verifyOnly && { do_not_replay: true }),
      selection_guidance:
        "Recheck the same window with discover and both IDs when fresh evidence indicates its visibility may have changed. If the task depends on choosing a different window or profile and the available evidence does not identify it, use clarify if available before continuing. Do not substitute a window on your own.",
      website_sign_in: "unverified",
    });
  if (!instance) throw stopped();
  const verifyVisible = async (windowSignal = signal) => {
    windowSignal.throwIfAborted();
    const current = await selectWindow(windowSignal);
    if ((await visibleChromeInstance(current, guard)) !== instance) throw stopped();
    windowSignal.throwIfAborted();
    return current;
  };
  const markUnverified = (unverified: boolean) => ledger.mark(instance, href, unverified);
  const confirmed = (
    result: "already_open" | "navigation_confirmed",
    state: Row,
    identity: WindowPageIdentity,
  ) => {
    guard();
    markUnverified(false);
    const observedPage = selectedPage(window, state, identity);
    const verified = observedPage?.url === href;
    if (verified) markPage({ instance, ...observedPage });
    return json({
      action: "goto_url",
      result,
      ...pageRead(observedPage),
      ...effectOutcome("confirmed"),
      window: target,
      website_sign_in: "unverified",
      selection_guidance: verified ? verifiedPageCaptureGuidance : pageVerificationGuidance,
    });
  };
  const unverified = () =>
    json({
      action: "goto_url",
      result: "navigation_unverified",
      ...skippedRead("navigation_unverified"),
      window: target,
      ...effectOutcome("unverified", {
        guidance:
          "Only current-document readback is available for this navigation in the original window.",
      }),
      website_sign_in: "unverified",
      selection_guidance:
        "The navigation outcome is unknown, not a confirmed failure. Do not resubmit the URL. For read-only verification in the original window, you can recheck its exact pid and window_id with discover if that candidate pair was returned this turn, then use page_info. This reports the current page, not whether the earlier navigation succeeded.",
    });
  if (verifyOnly) {
    const before = await pageIdentity(window, guard, signal, true);
    const state = await readbackWindow(client, window, guard, signal);
    window = await verifyVisible();
    const after = await pageIdentity(window, guard, signal);
    const observed = selectedPage(window, state, after);
    // This is a read of the currently selected page, not proof of the earlier submission.
    // Keep the replay record even if the expected URL happens to be selected now.
    if (before && after && observed?.url === href && samePage(before, after)) {
      markPage({ instance, ...observed });
      return json({
        action: "goto_url",
        result: "already_open",
        ...pageRead(observed),
        window: target,
        ...effectOutcome("confirmed"),
        website_sign_in: "unverified",
        selection_guidance: verifiedPageCaptureGuidance,
      });
    }
    return unverified();
  }
  const mutationSnapshot = async () => {
    const raw = await rawWindow(client, window, guard);
    if (raw.truncated === true || raw.elements_complete === false) {
      return readbackWindow(client, window, guard, signal);
    }
    return raw;
  };
  const anchor = await pageIdentity(window, guard, signal, true);
  const initial = await mutationSnapshot();
  const address = addressToken(window, initial);
  if (!address || !anchor) throw stopped();
  const before = currentDocumentUrl(initial);
  if (
    before !== undefined &&
    anchor.document &&
    (!exactHttps(anchor.document.url) || new URL(anchor.document.url).href !== before)
  )
    throw stopped();
  const provisional =
    !anchor.document &&
    before === undefined &&
    anchor.contentHost !== undefined &&
    // An unexposed renderer is not a document identity. Allow only known blank/new-tab shells.
    (address.value === "" ||
      address.value === "about:blank" ||
      address.value === "chrome://newtab/" ||
      address.value === "chrome://new-tab-page/");
  const verifyPage = async (state: Row, phase: "initial" | "focus" | "editing") => {
    const current = await pageIdentity(window, guard, signal);
    if (
      (!anchor.document && !provisional) ||
      !samePage(anchor, current) ||
      state.pid !== target.pid ||
      state.window_id !== target.window_id ||
      state.degraded === true ||
      dailyChromeActionRefused(state) ||
      (state.elements_complete === true &&
        projectedChromeShell(window, state)?.selectedTab === undefined)
    )
      throw stopped();
    if (state.elements_complete === true) {
      const observed = currentDocumentUrl(state, phase !== "initial");
      if (phase === "focus" && before && !observed) return false;
      if (observed !== before) throw stopped();
    }
    return true;
  };
  window = await verifyVisible();
  await verifyPage(initial, "initial");
  if (before === href) {
    if (selectedPage(window, initial, anchor)?.url !== href) throw stopped();
    return confirmed("already_open", initial, anchor);
  }
  // UIA ValuePattern can stage the URL without a click that might activate Chrome.
  // Never try the other path after dispatching a write.
  let focused = address;
  if (!address.writable || address.value === request.url) {
    await call("click", address.args);
    window = await verifyVisible();
    let focusedState = await mutationSnapshot();
    // Opening the omnibox can briefly hide the page URL in an otherwise complete UIA tree.
    // Reobserve once, never click twice or accept a changed page or address.
    if (!(await verifyPage(focusedState, "focus"))) {
      const previous = addressToken(window, focusedState);
      if (!previous) throw stopped();
      await delay(100, undefined, { signal });
      window = await verifyVisible();
      focusedState = await mutationSnapshot();
      if (
        focusedState.elements_complete !== true ||
        addressToken(window, focusedState)?.value !== previous.value
      )
        throw stopped();
      await verifyPage(focusedState, "editing");
    }
    const refreshed = addressToken(window, focusedState);
    if (!refreshed) throw stopped();
    focused = refreshed;
  }
  if (focused.value !== request.url)
    await call("set_value", { ...focused.args, value: request.url });
  window = await verifyVisible();
  const editedState = await mutationSnapshot();
  await verifyPage(editedState, "editing");
  const edited = addressToken(window, editedState);
  if (!edited || edited.value !== request.url) throw stopped();
  guard();
  // A single Enter can submit the URL. Escalate only if background delivery was definitely refused.
  const submit = async (
    address: NonNullable<ReturnType<typeof addressToken>>,
    mode: "background" | "foreground",
  ) => {
    let dispatched = false;
    guard();
    try {
      const result = await client.call(
        "press_key",
        { ...address.args, delivery_mode: mode, key: "return" },
        () => {
          dispatched = true;
          markUnverified(true);
          markDispatched?.();
        },
      );
      if (provesKeyNotSubmitted(result, mode)) markUnverified(false);
      guard();
      return result;
    } catch (error) {
      guard();
      if (!dispatched || isComputerAuthorizationBlocked(error)) throw error;
    }
  };
  const foreground = async () => {
    guard();
    const idle = await waitForForegroundIdle(signal);
    signal.throwIfAborted();
    guard();
    if (!idle)
      return json({
        action: "goto_url",
        result: "navigation_refused",
        ...skippedRead("navigation_refused"),
        window: target,
        code: "foreground_busy",
        dispatched: false,
        committed: "not_committed",
        ...effectOutcome("refused", {
          guidance:
            "The address was staged but Enter was not sent. Verify the exact window again if navigation is still needed.",
        }),
        website_sign_in: "unverified",
      });
    window = await verifyVisible();
    const refreshed = await mutationSnapshot();
    const currentAddress = addressToken(window, refreshed);
    if (!currentAddress || currentAddress.value !== request.url) throw stopped();
    await verifyPage(refreshed, "editing");
    return await submit(currentAddress, "foreground");
  };
  let mode = request.delivery_mode ?? "background";
  let submission = mode === "foreground" ? await foreground() : await submit(edited, mode);
  if (!submission) return unverified();
  if (submission instanceof ComputerObservation) return submission;
  if (
    request.delivery_mode === undefined &&
    (submission.code === "background_unavailable" ||
      submission.reason_code === "background_unavailable") &&
    provesKeyNotSubmitted(submission, "background")
  ) {
    mode = "foreground";
    submission = await foreground();
    if (!submission) return unverified();
    if (submission instanceof ComputerObservation) return submission;
  }
  if (dailyChromeActionRefused(submission)) {
    if (!provesKeyNotSubmitted(submission, mode)) return unverified();
    throw stopped();
  }
  if (
    mode === "background" &&
    [submission.delivery_mode, submission.route, submission.path].some(
      (value) => value === "foreground" || value === "global_input",
    )
  )
    return unverified();
  const deadline = performance.now() + readbackLimitMs;
  const pollSignal = AbortSignal.any([signal, AbortSignal.timeout(readbackLimitMs)]);
  for (const wait of readbackWaits) {
    if (performance.now() + wait >= deadline) break;
    try {
      if (wait) await delay(wait, undefined, { signal: pollSignal });
      window = await verifyVisible(pollSignal);
      const beforeRead = await pageIdentity(window, guard, pollSignal);
      if (beforeRead?.tab !== anchor.tab) break;
      const after = await readbackWindow(client, window, guard, pollSignal);
      window = await verifyVisible(pollSignal);
      if (performance.now() >= deadline) break;
      if (
        after.pid !== target.pid ||
        after.window_id !== target.window_id ||
        after.degraded === true ||
        dailyChromeActionRefused(after)
      )
        break;
      // Large documents can temporarily exceed the walk budget. Their partial
      // rows are never evidence; only retry while the original window is intact.
      if (after.elements_complete === false) {
        if (
          after.truncated === true &&
          ["node_budget", "time_budget", "timeout"].includes(text(after.truncation_reason))
        )
          continue;
        break;
      }
      if (!projectedChromeShell(window, after)) break;
      const observedHref = currentDocumentUrl(after);
      const afterRead = await pageIdentity(window, guard, pollSignal);
      if (afterRead?.tab !== anchor.tab) break;
      if (
        observedHref === href &&
        afterRead &&
        samePage(beforeRead, afterRead) &&
        afterRead.document &&
        exactHttps(afterRead.document.url) &&
        new URL(afterRead.document.url).href === href
      )
        return confirmed("navigation_confirmed", after, afterRead);
      if (observedHref && observedHref !== href && before && observedHref !== before) break;
    } catch (error) {
      guard();
      if (isComputerAuthorizationBlocked(error)) throw error;
      break;
    }
  }
  return unverified();
}
