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
import type { ChromePageIdentity } from "../../../platform/windows/browser/chromePageIdentity.ts";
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

export function currentDocumentUrl(state: Row) {
  if (!Array.isArray(state.elements)) return;
  const documents: Row[] = [];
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
    // The omnibox popup belongs to the browser. Any other competing document,
    // including one with no readable URL, makes the selected page ambiguous.
    if (url !== "chrome://omnibox-popup.top-chrome/") documents.push(element);
  }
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
  identity: ChromePageIdentity | undefined,
): PageReadback | undefined {
  const url = navigationReadback(window, state);
  const document = identity?.document;
  if (
    url &&
    identity &&
    document &&
    exactHttps(document.url) &&
    new URL(document.url).href === url &&
    projectedChromeShell(window, state)?.selectedTab !== undefined
  )
    return { url, tab: identity.tab, document: document.id };
}

function samePage(a: ChromePageIdentity, b: ChromePageIdentity | undefined) {
  return (
    a.tab === b?.tab &&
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
    const result = await client.call(name, args);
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
    identity: ChromePageIdentity,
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
      selection_guidance: "After discovering the same window, " + pageVerificationGuidance,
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
  const verifyPage = async (state: Row) => {
    const current = await pageIdentity(window, guard, signal);
    if (
      (!anchor.document && !provisional) ||
      !samePage(anchor, current) ||
      state.pid !== target.pid ||
      state.window_id !== target.window_id ||
      state.degraded === true ||
      dailyChromeActionRefused(state) ||
      (state.elements_complete === true && currentDocumentUrl(state) !== before) ||
      (state.elements_complete === true &&
        projectedChromeShell(window, state)?.selectedTab === undefined)
    )
      throw stopped();
  };
  window = await verifyVisible();
  await verifyPage(initial);
  if (before === href) {
    if (selectedPage(window, initial, anchor)?.url !== href) throw stopped();
    return confirmed("already_open", initial, anchor);
  }
  // Read fresh native-control tokens and recheck the selected tab and document before each input.
  await call("click", address.args);
  window = await verifyVisible();
  const focusedState = await mutationSnapshot();
  await verifyPage(focusedState);
  const focused = addressToken(window, focusedState);
  if (!focused) throw stopped();
  if (focused.value !== request.url)
    await call("set_value", { ...focused.args, value: request.url });
  window = await verifyVisible();
  const editedState = await mutationSnapshot();
  await verifyPage(editedState);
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
    await verifyPage(refreshed);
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
