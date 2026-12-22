import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { DesktopToolError } from "../../platform/toolContract.ts";
import { MissingExecutionContext, openPipe, type Send } from "./cdp.ts";
import type { ComputerActionGuard } from "../computer/windowRequest.ts";
import { changed, DialogPaused, DocumentReplaced, invalid, notAllowed, stopped } from "./errors.ts";
import {
  inspectedStyleProperties,
  projectBrowserStyles,
  projectBrowserViewport,
  type ViewportPoint,
} from "./interaction.ts";
import { browserExtractOperation, extractTextEnd } from "./extract.ts";
import {
  assertedCurrentTab,
  isDialogAction,
  isPageUrl,
  pageOrigin,
  requirePageUrl,
  type ActionTarget,
  type BrowserAction,
  type ConfirmBrowserHandoff,
} from "./protocol.ts";

import { createWorkflowEnvironment, type WorkflowAction } from "./workflow.ts";

const maxPngBase64 = 2 * 1024 * 1024;
const readWorldName = "codexbun-browser-read-v1";
const visibleElementOperation = `function (selector) {
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1) return false;
  const node = matches[0];
  if (!(node instanceof HTMLElement) || node.matches(":disabled") ||
      node.closest('[aria-disabled="true" i], [inert]') ||
      !node.checkVisibility({opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true})) return false;
  const rect = node.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 ||
      rect.left >= innerWidth || rect.top >= innerHeight) return false;
  const x = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
  const y = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
  return node.contains(document.elementFromPoint(x, y));
}`;

type ReadOperation =
  | { kind: "ready" }
  | { kind: "page" }
  | { kind: "visible" | "exists"; selector: string }
  | { kind: "extract"; offset: number; limit: number };

type FixedReader = "visible" | "extract";

function readExpression(operation: ReadOperation, installed: ReadonlySet<FixedReader>) {
  switch (operation.kind) {
    case "ready":
      return "document.readyState";
    case "page":
      return `({url: location.href, title: document.title.slice(0, 512),
        text: (document.body?.innerText ?? "").slice(0, 6000), ready: document.readyState,
        viewport: {width: innerWidth, height: innerHeight, scale: devicePixelRatio}})`;
    case "exists":
      return `document.querySelector(${JSON.stringify(operation.selector)}) !== null`;
    case "visible":
      return `${installed.has("visible") ? "" : `globalThis.codexbunVisibleElement = (${visibleElementOperation});\n`}globalThis.codexbunVisibleElement(${JSON.stringify(operation.selector)})`;
    case "extract":
      return `${installed.has("extract") ? "" : `globalThis.codexbunExtract = (${browserExtractOperation});\n`}globalThis.codexbunExtract(${operation.offset}, ${operation.limit}, ${extractTextEnd})`;
  }
}

type Target = { targetId: string; type: string; url: string; title: string; subtype?: string };

export async function openBrowser(
  options: Parameters<typeof openPipe>[0],
  signal: AbortSignal,
  markLaunchDispatched?: () => void,
) {
  type Tab = { id: string; session: string };
  type Dialog = {
    id: string;
    tab: Tab;
    origin?: string;
    frameId?: string;
    type: "alert" | "confirm" | "prompt" | "beforeunload";
    message: string;
  };
  let selected: Tab | undefined;
  type ViewportLayout = {
    w: number;
    h: number;
    x: number;
    y: number;
    scale: number;
    ratio: number;
  };
  let visualFrame:
    | { id: string; tab: Tab; frame: Frame; layout: ViewportLayout; expires: number }
    | undefined;
  let lostTabId: string | undefined;
  let listedRecoveryTabs = new Map<string, string>();
  // At most one main-document read environment per browser. Never use it for
  // arbitrary script, input, or a document without a stable loader identity.
  let preparedRead:
    | { tab: Tab; frame: Frame; context: number; installed: ReadonlySet<FixedReader> }
    | undefined;
  let environment:
    | {
        tab: Tab;
        frame: Frame;
        workflow: ReturnType<typeof createWorkflowEnvironment>;
        scriptWorld: string;
      }
    | undefined;
  const invalidateEnvironment = () => {
    environment = undefined;
  };
  let dialog: Dialog | undefined;
  let dialogEpoch = 0;
  let approvedPage: { tab: Tab; origin: string; windowId: number } | undefined;
  const handoffWindows = new Map<string, number>();
  let handoffWait: { stop: AbortController; modal: boolean } | undefined;
  let resolution: { dialog: Dialog; confirm: (accepted: boolean) => void } | undefined;
  const markLost = (tab: Tab) => {
    if (selected !== tab) return;
    dialog = undefined;
    approvedPage = undefined;
    selected = undefined;
    lostTabId = tab.id;
    invalidateEnvironment();
    listedRecoveryTabs.clear();
    preparedRead = undefined;
  };
  function onEvent(method: string, params: Record<string, unknown>, sessionId?: string) {
    const tab = selected;
    if (!tab) return;
    if (
      (method === "Target.detachedFromTarget" && params.sessionId === tab.session) ||
      (method === "Inspector.detached" && sessionId === tab.session)
    ) {
      markLost(tab);
      handoffWait?.stop.abort();
      pipe.interruptTab(tab.session, changed(), true);
      return;
    }
    if (sessionId !== tab.session) return;
    if (handoffWait) {
      // Do not retain or disclose Chrome dialog content while the user is in control.
      if (method === "Page.javascriptDialogOpening") handoffWait.modal = true;
      if (method === "Page.javascriptDialogClosed") handoffWait.modal = false;
      return;
    }
    const frameId = typeof params.frameId === "string" ? params.frameId : undefined;
    if (method === "Page.frameDetached" && frameId === preparedRead?.frame.id)
      preparedRead = undefined;
    const mainNavigation =
      (method === "Page.frameNavigated" &&
        typeof params.frame === "object" &&
        params.frame !== null &&
        !("parentId" in params.frame)) ||
      ((method === "Page.frameDetached" || method === "Page.navigatedWithinDocument") &&
        frameId !== undefined &&
        frameId === environment?.frame.id);
    if (mainNavigation) invalidateEnvironment();
    if (method === "Page.javascriptDialogOpening") {
      invalidateEnvironment();
      dialogEpoch++;
      preparedRead = undefined;
      const { type, url, message } = params;
      if (type !== "alert" && type !== "confirm" && type !== "prompt" && type !== "beforeunload")
        return;
      dialog = {
        id: randomUUID(),
        tab,
        frameId,
        type,
        origin: typeof url === "string" && isPageUrl(url) ? pageOrigin(url) : undefined,
        message: typeof message === "string" ? message.slice(0, 2400) : "",
      };
      pipe.interruptTab(tab.session, new DialogPaused());
    } else if (dialog && (!frameId || !dialog.frameId || frameId === dialog.frameId)) {
      if (method === "Page.javascriptDialogClosed") {
        const closed = dialog;
        dialog = undefined;
        if (resolution?.dialog === closed && typeof params.result === "boolean")
          resolution.confirm(params.result);
      } else if (method === "Page.frameDetached" && frameId && frameId === dialog.frameId) {
        dialog = undefined;
      }
    }
  }
  const pipe = await openPipe(options, signal, onEvent, markLaunchDispatched);
  void pipe.exited.then(() => handoffWait?.stop.abort());
  const dialogState = () => dialog && { dialog_id: dialog.id, tab_id: dialog.tab.id };
  const send: Send = async (method, params, session, markDispatched) => {
    if (dialog && session === dialog.tab.session) throw new DialogPaused();
    return markDispatched
      ? pipe.send(method, params, session, markDispatched)
      : pipe.send(method, params, session);
  };
  const getTargets = async () =>
    (await send<{ targetInfos: Target[] }>("Target.getTargets")).targetInfos;
  const pageTargets = (targets: Target[]) =>
    targets.filter((info) => info.type === "page" && !info.subtype && isPageUrl(info.url));
  const getTabs = async () => pageTargets(await getTargets());
  async function refreshTargetLoss() {
    const tab = selected;
    const targets = await getTargets();
    // The target list can expose a close before its detach event arrives.
    if (tab && !targets.some(({ targetId }) => targetId === tab.id)) markLost(tab);
    return targets;
  }
  async function select(
    id: string,
    dispatch?: () => void,
    revalidateSelection?: () => Promise<void>,
    markDispatched?: () => void,
  ) {
    if (dialog) throw new DialogPaused();
    if (!(await getTabs()).some((tab) => tab.targetId === id)) throw notAllowed();
    if (dialog) throw new DialogPaused();
    if (selected?.id === id) return;
    const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", {
      targetId: id,
      flatten: true,
    });
    try {
      await revalidateSelection?.();
      if (dialog) throw new DialogPaused();
      dispatch?.();
    } catch (error) {
      await send("Target.detachFromTarget", { sessionId }).catch(() => {});
      throw error;
    }
    const previous = selected;
    invalidateEnvironment();
    selected = { id, session: sessionId };
    lostTabId = undefined;
    listedRecoveryTabs.clear();
    preparedRead = undefined;
    if (previous)
      await send("Target.detachFromTarget", { sessionId: previous.session }).catch(() => {});
    await send("Page.enable", {}, sessionId);
    if (dialog) throw new DialogPaused();
    dispatch?.();
    await send("Target.activateTarget", { targetId: id }, undefined, markDispatched);
  }
  async function active() {
    const tab = selected;
    if (!tab || !pageTargets(await refreshTargetLoss()).some((entry) => entry.targetId === tab.id))
      throw notAllowed();
    if (selected !== tab) throw changed();
    return tab;
  }
  function assertTab(entry: BrowserAction) {
    const id = assertedCurrentTab(entry);
    if (id !== undefined && selected?.id !== id) throw changed();
  }
  async function frame(tab: { session: string }) {
    const result = await send<{
      frameTree: {
        frame: {
          id: string;
          url: string;
          urlFragment?: string;
          loaderId?: string;
          unreachableUrl?: string;
        };
      };
    }>("Page.getFrameTree", {}, tab.session);
    const value = result.frameTree.frame;
    if (value.unreachableUrl) throw notAllowed();
    // CDP reports the fragment separately from the frame URL, including the leading '#'.
    const url = requirePageUrl(value.url + (value.urlFragment ?? ""));
    return { ...value, url };
  }
  type Selected = Awaited<ReturnType<typeof active>>;
  type Frame = Awaited<ReturnType<typeof frame>>;
  const sameDocument = (left: Frame, right: Frame) =>
    left.id === right.id && left.loaderId === right.loaderId && left.url === right.url;
  async function assertDocument(tab: Selected, expected: Frame) {
    if (!sameDocument(expected, await frame(tab))) throw new DocumentReplaced();
  }
  async function windowFor(tab: Tab) {
    const { windowId, bounds } = await send<{
      windowId: number;
      bounds?: { windowState?: string; width?: number; height?: number };
    }>("Browser.getWindowForTarget", { targetId: tab.id });
    if (
      !Number.isSafeInteger(windowId) ||
      windowId <= 0 ||
      !bounds ||
      !["normal", "maximized", "fullscreen"].includes(bounds.windowState ?? "") ||
      !Number.isSafeInteger(bounds.width) ||
      (bounds.width ?? 0) <= 0 ||
      !Number.isSafeInteger(bounds.height) ||
      (bounds.height ?? 0) <= 0
    )
      throw changed();
    return windowId;
  }
  async function rememberApprovedPage(origin: string | undefined) {
    approvedPage = undefined;
    const tab = selected;
    if (!options.headed || !tab || !origin || origin === "about:blank" || dialog) return;
    try {
      const windowId = await windowFor(tab);
      if (selected !== tab || dialog) return;
      // A read can reuse tab/origin consent, but it cannot authorize moving the
      // same CDP target to another physical window for a sensitive handoff.
      const originalWindow = handoffWindows.get(tab.id);
      if (originalWindow !== undefined && originalWindow !== windowId) return;
      handoffWindows.set(tab.id, windowId);
      approvedPage = { tab, origin, windowId };
    } catch {
      // Ordinary browsing does not require a visible window. It just cannot hand off.
    }
  }
  async function handoff(tabId: string, lifetime: AbortSignal, confirm: ConfirmBrowserHandoff) {
    preparedRead = undefined;
    const approved = approvedPage;
    if (!approved || approved.tab !== selected || selected.id !== tabId || dialog) throw changed();
    const { tab, origin, windowId } = approved;
    async function identify() {
      const { targetInfo } = await send<{ targetInfo: Target }>("Target.getTargetInfo", {
        targetId: tab.id,
      });
      if (
        targetInfo?.targetId !== tab.id ||
        targetInfo.type !== "page" ||
        targetInfo.subtype ||
        pageOrigin(targetInfo.url) !== origin
      )
        throw changed();
      const before = await frame(tab);
      if (pageOrigin(before.url) !== origin) throw changed();
      if (
        (await windowFor(tab)) !== windowId ||
        (await evaluate<string>("document.visibilityState", tab, before, "codexbun-handoff")) !==
          "visible" ||
        (await windowFor(tab)) !== windowId ||
        selected !== tab ||
        dialog ||
        handoffWait?.modal
      )
        throw changed();
      await assertDocument(tab, before);
    }
    await identify();
    lifetime.throwIfAborted();
    const waiting = { stop: new AbortController(), modal: false };
    handoffWait = waiting;
    const stop = AbortSignal.any([lifetime, waiting.stop.signal]);
    const cancelled = Promise.withResolvers<boolean>();
    const cancel = () => cancelled.resolve(false);
    stop.addEventListener("abort", cancel, { once: true });
    try {
      stop.throwIfAborted();
      invalidateEnvironment();
      // No CDP requests (including read-only ones) are sent while the card is waiting.
      if ((await Promise.race([confirm(stop), cancelled.promise])) !== true) throw stopped();
      stop.throwIfAborted();
      if (waiting.modal) throw changed();
      await identify();
      stop.throwIfAborted();
    } finally {
      stop.removeEventListener("abort", cancel);
      handoffWait = undefined;
    }
  }
  async function evaluate<T>(
    expression: string,
    tab?: Selected,
    expected?: Frame,
    worldName = "codexbun-browser",
    dispatch?: () => void,
    markDispatched?: () => void,
  ) {
    tab ??= await active();
    const before = await frame(tab);
    if (expected && !sameDocument(expected, before)) throw stopped();
    const { executionContextId } = await send<{ executionContextId: number }>(
      "Page.createIsolatedWorld",
      {
        frameId: before.id,
        worldName,
      },
      tab.session,
    );
    if (dispatch) {
      await assertDocument(tab, before);
      dispatch();
    }
    const { result, exceptionDetails } = await send<{
      result: { value?: T };
      exceptionDetails?: unknown;
    }>(
      "Runtime.evaluate",
      { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true },
      tab.session,
      markDispatched,
    );
    await assertDocument(tab, before);
    if (exceptionDetails) throw new DesktopToolError("invalid_arguments");
    return result.value as T;
  }
  function documentEnvironment(tab: Selected, expected: Frame) {
    if (!expected.loaderId) throw stopped();
    if (environment?.tab === tab && sameDocument(environment.frame, expected)) return environment;
    return (environment = {
      tab,
      frame: expected,
      workflow: createWorkflowEnvironment(),
      scriptWorld: `codexbun-model-${randomUUID()}`,
    });
  }
  async function executeWorkflow(
    entry: WorkflowAction,
    expected: Frame | undefined,
    guard?: ComputerActionGuard,
  ) {
    const tab = selected;
    if (!tab || !expected) throw stopped();
    await assertDocument(tab, expected);
    guard?.();
    const current = documentEnvironment(tab, expected);
    const check = () => {
      signal.throwIfAborted();
      guard?.();
      if (environment !== current || selected !== tab) throw stopped();
    };
    const validate = async () => {
      check();
      await assertDocument(tab, expected);
      check();
    };
    return current.workflow.call(
      entry,
      validate,
      (step) =>
        evaluateRead(
          step.step === "page_info"
            ? { kind: "page" }
            : { kind: "extract", offset: step.offset, limit: step.limit },
          expected,
          check,
        ),
      async ({ test, selector }) => {
        const kind = test === "exists" || test === "not_exists" ? "exists" : "visible";
        const matched = await evaluateRead<boolean>({ kind, selector }, expected, check);
        if (typeof matched !== "boolean") throw stopped();
        return test === "not_exists" || test === "not_visible" ? !matched : matched;
      },
      signal,
    );
  }
  async function evaluateRead<T>(
    operation: ReadOperation,
    expected?: Frame,
    guard?: ComputerActionGuard,
    canRetry?: () => boolean,
    deadline?: number,
  ) {
    if (!expected) throw stopped();
    const epoch = dialogEpoch;
    const tab = await active();
    const before = await frame(tab);
    const previous = preparedRead;
    preparedRead = undefined;
    if (!sameDocument(expected, before)) throw new DocumentReplaced();
    const cached =
      before.loaderId && previous?.tab === tab && sameDocument(previous.frame, before)
        ? previous
        : undefined;

    const assertReadAllowed = () => {
      signal.throwIfAborted();
      guard?.();
      if (dialog) throw new DialogPaused();
      if (dialogEpoch !== epoch || selected !== tab) throw stopped();
    };
    const read = async (prepared?: typeof cached, restarting = false) => {
      assertReadAllowed();
      const context =
        prepared?.context ??
        (
          await send<{ executionContextId: number }>(
            "Page.createIsolatedWorld",
            { frameId: before.id, worldName: readWorldName },
            tab.session,
          )
        ).executionContextId;
      if (restarting) await assertDocument(tab, before);
      assertReadAllowed();
      if (restarting && deadline !== undefined && performance.now() >= deadline) throw stopped();
      if (!Number.isSafeInteger(context) || context < 1) throw stopped();
      // The compiled functions retain no inputs, results, DOM nodes or authorization.
      const installed = new Set<FixedReader>(prepared?.installed);
      const { result, exceptionDetails } = await send<{
        result: { value?: T };
        exceptionDetails?: unknown;
      }>(
        "Runtime.evaluate",
        {
          expression: readExpression(operation, installed),
          contextId: context,
          returnByValue: true,
          awaitPromise: true,
        },
        tab.session,
      );
      await assertDocument(tab, before);
      assertReadAllowed();
      if (exceptionDetails) throw invalid();
      if (operation.kind === "visible" || operation.kind === "extract")
        installed.add(operation.kind);
      if (before.loaderId) preparedRead = { tab, frame: before, context, installed };
      return result.value as T;
    };

    try {
      return await read(cached);
    } catch (error) {
      if (!(error instanceof MissingExecutionContext) || !cached) throw error;
      assertReadAllowed();
      if ((await active()) !== tab) throw stopped();
      await assertDocument(tab, before);
      assertReadAllowed();
      if ((deadline !== undefined && performance.now() >= deadline) || (canRetry && !canRetry()))
        throw stopped();
      return read(undefined, true);
    }
  }
  async function navigate(
    url: string,
    expected?: Frame,
    dispatch?: () => void,
    markDispatched?: () => void,
  ) {
    const tab = await active();
    invalidateEnvironment();
    preparedRead = undefined;
    if (expected) await assertDocument(tab, expected);
    dispatch?.();
    const result = await send<{
      frameId: string;
      loaderId?: string;
      errorText?: string;
      isDownload?: boolean;
    }>("Page.navigate", { url }, tab.session, markDispatched);
    if (result.errorText || result.isDownload) throw stopped();
    const dest = await frame(tab);
    if (dest.id !== result.frameId || (result.loaderId && dest.loaderId !== result.loaderId))
      throw stopped();
    return new URL(dest.url).href === new URL(url).href
      ? { tab_id: tab.id, url: dest.url }
      : { tab_id: tab.id, redirected: true };
  }
  async function clickAt(
    x: number,
    y: number,
    tab?: Selected,
    document?: Frame,
    dispatch?: () => void,
    markDispatched?: () => void,
  ) {
    tab ??= await active();
    const before = document ?? (await frame(tab));
    const bounds = await evaluate<{ w: number; h: number }>(
      "({w: innerWidth, h: innerHeight})",
      tab,
      before,
    );
    if (x < 0 || y < 0 || x >= bounds.w || y >= bounds.h) throw invalid();
    await assertDocument(tab, before);
    dispatch?.();
    await send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", button: "left", buttons: 1, x, y, clickCount: 1 },
      tab.session,
      markDispatched,
    );
    await send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", button: "left", buttons: 0, x, y, clickCount: 1 },
      tab.session,
    );
    return { dispatched: true };
  }
  const layout = (tab: Tab, before: Frame) =>
    evaluate<ViewportLayout>(
      "({w:innerWidth,h:innerHeight,x:scrollX,y:scrollY,scale:visualViewport?.scale ?? 1,ratio:devicePixelRatio})",
      tab,
      before,
    );
  function viewportGuard(tab: Tab, before: Frame, id: string, guard?: () => void) {
    const lease = visualFrame;
    if (
      !lease ||
      lease.id !== id ||
      lease.tab !== tab ||
      Date.now() >= lease.expires ||
      !(before.loaderId && sameDocument(before, lease.frame))
    )
      throw changed();
    const verify = async () => {
      guard?.();
      if (
        (await active()) !== tab ||
        JSON.stringify(await layout(tab, before)) !== JSON.stringify(lease.layout)
      )
        throw changed();
      await assertDocument(tab, before);
      guard?.();
    };
    return verify;
  }
  async function verifiedPoints(
    tab: Tab,
    before: Frame,
    id: string,
    points: ViewportPoint[],
    guard?: () => void,
  ) {
    const verify = viewportGuard(tab, before, id, guard);
    await verify();
    // Coordinates must hit the main document. Avoid sensitive fields and embedded content.
    const allowed = await evaluate<boolean>(
      `(${JSON.stringify(points)}).every(({x,y})=>{
      if (x >= innerWidth || y >= innerHeight) return false;
      const node=document.elementFromPoint(x,y);
      return node instanceof HTMLElement && !node.closest('iframe,frame,embed,object,input,textarea,select,[contenteditable],[role=textbox],[role=combobox],[inert]');
    })`,
      tab,
      before,
    );
    if (!allowed) throw notAllowed();
    await verify();
    visualFrame = undefined;
    return verify;
  }
  async function pointerPath(
    action: "drag" | "move_path",
    id: string,
    points: ViewportPoint[],
    before: Frame | undefined,
    guard?: () => void,
    dispatch?: () => void,
    markDispatched?: () => void,
  ) {
    const tab = await active();
    before ??= await frame(tab);
    const verify = await verifiedPoints(tab, before, id, points, guard);
    const first = points[0]!;
    let last = first;
    let pressed = false;
    const sendMouse = (type: string, point: ViewportPoint, buttons: number, button?: "left") =>
      send(
        "Input.dispatchMouseEvent",
        { type, ...point, buttons, ...(button && { button, clickCount: 1 }) },
        tab.session,
        markDispatched,
      );
    dispatch?.();
    try {
      if (action === "drag") {
        pressed = true;
        await sendMouse("mousePressed", first, 1, "left");
      }
      for (const point of action === "drag" ? points.slice(1) : points) {
        await verify();
        last = point;
        await sendMouse("mouseMoved", point, pressed ? 1 : 0);
      }
      if (pressed) {
        await verify();
        // The release is a dispatch, and cannot be retried on an unknown result.
        pressed = false;
        await sendMouse("mouseReleased", last, 0, "left");
      }
      return { dispatched: true };
    } catch (error) {
      if (pressed && selected === tab) {
        // Tear down this CDP session's depressed button only if the same document is still present.
        try {
          await verify();
          await sendMouse("mouseReleased", last, 0, "left");
        } catch {
          /* uncertain */
        }
      }
      throw error;
    }
  }
  async function actionTarget(
    entries: readonly BrowserAction[],
    state: { standaloneSelection: boolean; needsObservation?: true },
  ): Promise<{
    binding: ActionTarget | undefined;
    expected?: Frame;
    origin?: string;
    expectedDialog?: Dialog;
  }> {
    for (const entry of entries) assertTab(entry);
    const entry = entries[0]!;
    if (isDialogAction(entry)) return dialogTarget(entry);
    if (dialog && state.needsObservation && entry.action === "select_tab") throw notAllowed();
    if (dialog) throw new DialogPaused();
    if (entry.action === "list_tabs") return { binding: undefined };
    if (entry.action === "select_tab") {
      const targets = await refreshTargetLoss();
      if (lostTabId || state.needsObservation) {
        if (!state.standaloneSelection) throw notAllowed();
        const original = lostTabId;
        const expectedUrl = listedRecoveryTabs.get(entry.tab_id);
        if (!original || selected || !expectedUrl) throw notAllowed();
        const revalidate = async () => {
          const latest = await getTargets();
          if (
            selected ||
            lostTabId !== original ||
            listedRecoveryTabs.get(entry.tab_id) !== expectedUrl ||
            latest.some(({ targetId }) => targetId === original) ||
            !pageTargets(latest).some(
              ({ targetId, url }) => targetId === entry.tab_id && url === expectedUrl,
            )
          )
            throw changed();
        };
        await revalidate();
        const origin = pageOrigin(expectedUrl);
        return {
          binding: {
            oneShot: true,
            target: { id: entry.tab_id, contextId: expectedUrl, label: origin },
            revalidate,
          },
        };
      }
      const tab = pageTargets(targets).find((candidate) => candidate.targetId === entry.tab_id);
      if (!tab) throw notAllowed();
      const origin = pageOrigin(tab.url);
      return {
        origin,
        binding: {
          target: { id: tab.targetId, contextId: origin, label: origin },
          async revalidate() {
            const current = pageTargets(await refreshTargetLoss()).find(
              (candidate) => candidate.targetId === tab.targetId,
            );
            if (lostTabId) throw changed();
            if (!current || pageOrigin(current.url) !== origin) throw stopped();
          },
        },
      };
    }
    const destination =
      entry.action === "new_tab" || entry.action === "goto_url" ? pageOrigin(entry.url) : undefined;
    if (lostTabId) throw notAllowed();
    if (!selected && entry.action === "page_info")
      throw new DesktopToolError("browser_running_no_selected_page");
    if (entry.action === "new_tab" || (!selected && entry.action === "goto_url")) {
      return {
        binding: {
          target: { id: "new-tab", contextId: destination!, label: destination! },
          revalidate: async () => {
            if (selected) await refreshTargetLoss();
            if (lostTabId) throw changed();
            if (entry.action === "goto_url" && selected) throw stopped();
          },
        },
      };
    }
    const tab = await active();
    const expected = await frame(tab);
    const validateViewport =
      (entry.action === "drag" || entry.action === "move_path" || entry.action === "click_at_xy") &&
      entry.viewport_id
        ? viewportGuard(tab, expected, entry.viewport_id)
        : undefined;
    await validateViewport?.();
    const origin = pageOrigin(expected.url);
    return {
      expected,
      origin,
      binding: {
        target: {
          id: tab.id,
          contextId: JSON.stringify([origin, destination ?? null]),
          label: destination && destination !== origin ? `${origin} → ${destination}` : origin,
        },
        async revalidate() {
          if ((await active()).id !== tab.id) throw stopped();
          await assertDocument(tab, expected);
          await validateViewport?.();
        },
      },
    };
  }
  async function dialogTarget(entry: BrowserAction) {
    const current = dialog;
    if (!current) {
      if (entry.action === "handle_dialog") throw changed();
      return { binding: undefined };
    }
    if (!current.origin) throw notAllowed();
    if (entry.action === "handle_dialog") {
      if (entry.dialog_id !== current.id || entry.tab_id !== current.tab.id) throw changed();
      if (current.type === "beforeunload" && entry.accept) throw notAllowed();
      if ((entry.text !== undefined) !== (entry.accept && current.type === "prompt"))
        throw invalid();
    }
    const origin = current.origin;
    return {
      expectedDialog: current,
      binding: {
        target: {
          id: current.tab.id,
          contextId: JSON.stringify([origin, current.id]),
          label: origin,
        },
        async revalidate() {
          await active();
          if (dialog !== current || selected !== current.tab) throw changed();
        },
      },
    };
  }
  async function waitForElement(
    entry: Extract<BrowserAction, { action: "wait_for_element" }>,
    expected: Frame | undefined,
    guard?: ComputerActionGuard,
  ) {
    const tab = selected;
    if (!expected || !tab || (entry.tab_id !== undefined && tab.id !== entry.tab_id))
      throw changed();
    const deadline = performance.now() + entry.timeout_ms;
    let retried = false;
    const canRetry = () => {
      if (retried) return false;
      retried = true;
      return true;
    };
    for (;;) {
      signal.throwIfAborted();
      guard?.();
      if (selected !== tab) throw changed();
      const remaining = deadline - performance.now();
      if (remaining <= 0) return { status: "timeout" };
      const timer = new AbortController();
      try {
        const ready = await Promise.race([
          evaluateRead<boolean>(
            { kind: "visible", selector: entry.selector },
            expected,
            guard,
            canRetry,
            deadline,
          ),
          delay(Math.ceil(remaining), undefined, { signal: timer.signal, ref: false }).then(() => {
            // The timed-out read is still in flight; retire the connection rather than
            // returning a normal timeout while Chrome may still execute its probe.
            void pipe.close();
            throw stopped();
          }),
        ]);
        guard?.();
        signal.throwIfAborted();
        if (ready === true && performance.now() <= deadline) return { status: "ready" };
      } finally {
        timer.abort();
      }
      const rest = deadline - performance.now();
      if (rest > 0) await delay(Math.min(100, Math.ceil(rest)), undefined, { signal });
    }
  }
  async function execute(
    entry: BrowserAction,
    expected?: Frame,
    expectedDialog?: Dialog,
    actionGuard?: ComputerActionGuard,
    dispatch?: () => void,
    revalidateSelection?: () => Promise<void>,
    markDispatched?: () => void,
  ): Promise<{ value: unknown; image?: string; screenKey?: string }> {
    assertTab(entry);
    if (dialog && !isDialogAction(entry)) throw new DialogPaused();
    if (
      entry.action === "click" ||
      entry.action === "fill_input" ||
      entry.action === "js" ||
      entry.action === "select_tab" ||
      entry.action === "new_tab" ||
      entry.action === "goto_url" ||
      (entry.action === "click_at_xy" && !entry.viewport_id)
    )
      visualFrame = undefined;
    switch (entry.action) {
      case "handoff":
        throw notAllowed();
      case "dialog_info": {
        if (dialog !== expectedDialog) throw changed();
        return {
          value: expectedDialog
            ? {
                ...dialogState(),
                type: expectedDialog.type,
                origin: expectedDialog.origin,
                message: expectedDialog.message,
                supported: true,
                ...(expectedDialog.type === "beforeunload" && { can_accept: false }),
              }
            : null,
        };
      }
      case "handle_dialog": {
        if (!expectedDialog || dialog !== expectedDialog || selected !== expectedDialog.tab)
          throw changed();
        const receipt = Promise.withResolvers<boolean>();
        resolution = { dialog: expectedDialog, confirm: receipt.resolve };
        const timer = new AbortController();
        try {
          dispatch?.();
          const [, accepted] = await Promise.race([
            Promise.all([
              pipe.send(
                "Page.handleJavaScriptDialog",
                {
                  accept: entry.accept,
                  ...(entry.text !== undefined && { promptText: entry.text }),
                },
                expectedDialog.tab.session,
                markDispatched,
              ),
              receipt.promise,
            ]),
            delay(8000, undefined, { signal: AbortSignal.any([timer.signal, signal]) }).then(() => {
              throw stopped();
            }),
          ]);
          if (accepted !== entry.accept) throw changed();
          return { value: { dialog_id: entry.dialog_id, tab_id: entry.tab_id, accepted } };
        } finally {
          resolution = undefined;
          timer.abort();
        }
      }
      case "list_tabs": {
        const targets = await refreshTargetLoss();
        const listed = pageTargets(targets).slice(0, 32);
        listedRecoveryTabs =
          !selected && lostTabId && !targets.some(({ targetId }) => targetId === lostTabId)
            ? new Map(listed.map(({ targetId, url }) => [targetId, url]))
            : new Map();
        return {
          value: listed.map((tab) => ({
            tab_id: tab.targetId,
            url: tab.url.slice(0, 2048),
            title: tab.title.slice(0, 512),
            selected: selected?.id === tab.targetId,
          })),
        };
      }
      case "select_tab":
        await select(entry.tab_id, dispatch, revalidateSelection, markDispatched);
        return { value: { tab_id: entry.tab_id } };
      case "goto_url":
      case "new_tab": {
        if (lostTabId) throw changed();
        if (entry.action === "goto_url" && selected)
          return { value: await navigate(entry.url, expected, dispatch, markDispatched) };
        const tabs = pageTargets(await refreshTargetLoss());
        if (lostTabId) throw changed();
        const reuseBlankTab =
          options.profile === "fresh" &&
          !selected &&
          tabs.length === 1 &&
          tabs[0].url === "about:blank";
        if (!reuseBlankTab) dispatch?.();
        const tab = reuseBlankTab
          ? tabs[0]
          : await send<{ targetId: string }>(
              "Target.createTarget",
              { url: "about:blank" },
              undefined,
              markDispatched,
            );
        await select(tab.targetId, dispatch, undefined, markDispatched);
        return { value: await navigate(entry.url, undefined, dispatch, markDispatched) };
      }

      case "wait_for_element":
        return { value: await waitForElement(entry, expected, actionGuard) };
      case "wait_for_load":
        for (let poll = 0, retryBudget = 1; poll < 100; poll++) {
          actionGuard?.();
          const ready =
            (await evaluateRead(
              { kind: "ready" },
              expected,
              actionGuard,
              () => retryBudget-- > 0,
            )) === "complete";
          actionGuard?.();
          if (ready) return { value: { ready: true } };
          await delay(100, undefined, { signal });
        }
        throw stopped();
      case "page_info":
        return { value: await evaluateRead({ kind: "page" }, expected, actionGuard) };
      case "extract":
        return {
          value: await evaluateRead(
            { kind: "extract", offset: entry.offset, limit: entry.limit },
            expected,
            actionGuard,
          ),
        };
      case "workflow":
        return { value: await executeWorkflow(entry, expected, actionGuard) };
      case "js": {
        const tab = selected;
        if (!tab || !expected) throw stopped();
        const current = documentEnvironment(tab, expected);
        try {
          const value = await evaluate(
            entry.expression,
            tab,
            expected,
            current.scriptWorld,
            () => {
              if (environment !== current || selected !== tab) throw stopped();
              dispatch?.();
            },
            markDispatched,
          );
          if (environment !== current || selected !== tab) throw stopped();
          return { value };
        } catch (error) {
          // A failed model script may already have started. Never retry or expose its state.
          if (environment === current) invalidateEnvironment();
          throw error;
        }
      }
      case "click_at_xy": {
        const tab = await active();
        const before = expected ?? (await frame(tab));
        if (entry.viewport_id)
          await verifiedPoints(tab, before, entry.viewport_id, [entry], actionGuard);
        return { value: await clickAt(entry.x, entry.y, tab, before, dispatch, markDispatched) };
      }
      case "drag":
      case "move_path":
        return {
          value: await pointerPath(
            entry.action,
            entry.viewport_id,
            entry.path,
            expected,
            actionGuard,
            dispatch,
            markDispatched,
          ),
        };
      case "inspect_styles": {
        const tab = await active();
        const before = expected ?? (await frame(tab));
        const data = await evaluate(
          `(()=>{
          const matches=document.querySelectorAll(${JSON.stringify(entry.selector)});
          if(matches.length!==1 || !(matches[0] instanceof HTMLElement) || matches[0].closest("input,textarea,select,[contenteditable],iframe,frame,embed,object")) return null;
          const style=getComputedStyle(matches[0]);
          return {styles:Object.fromEntries(${JSON.stringify(inspectedStyleProperties)}.map(key=>[key,style[key]]))};
        })()`,
          tab,
          before,
        );
        const projected = projectBrowserStyles(data);
        if (!projected) throw notAllowed();
        return { value: projected };
      }
      case "diagnostics": {
        const tab = await active();
        const before = expected ?? (await frame(tab));
        const data = await evaluate(
          `(()=>{
          const entries=performance.getEntriesByType('resource').slice(0,250);
          const statusCounts={success:0,redirect:0,clientError:0,serverError:0,unavailable:0};
          let total=0,max=0;
          for(const entry of entries){
            const elapsed=Number.isFinite(entry.duration)?Math.max(0,Math.min(345600,entry.duration)):0;
            max=Math.max(max,elapsed);total+=elapsed;
            const code=entry.responseStatus;
            statusCounts[code>=200&&code<600?['success','redirect','clientError','serverError'][Math.floor(code/100)-2]:'unavailable']++;
          }
          return {resourceCount:entries.length,durationMs:{total:Math.round(total),max:Math.round(max)},statusCounts};
        })()`,
          tab,
          before,
        );
        return { value: data };
      }
      case "click": {
        const tab = await active();
        const before = expected ?? (await frame(tab));
        // Scroll and focus/select can change the page. Track their writes separately
        // from the session's final mouse or text dispatch, which may never follow.
        const point = await evaluate<{ x: number; y: number } | null>(
          `(() => {
          const node = document.querySelector(${JSON.stringify(entry.selector)});
          if (!(node instanceof HTMLElement) || node.matches(":disabled")) return null;
          node.scrollIntoView({block: "center", inline: "nearest", behavior: "instant"});
          const rect = node.getBoundingClientRect();
          const x = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
          const y = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
          return node.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
        })()`,
          tab,
          before,
          undefined,
          actionGuard,
          markDispatched,
        );
        if (!point) throw notAllowed();
        return { value: await clickAt(point.x, point.y, tab, before, dispatch, markDispatched) };
      }
      case "fill_input": {
        const tab = await active();
        const before = expected ?? (await frame(tab));
        const query = JSON.stringify(entry.selector);
        const focused = await evaluate<boolean>(
          `(() => {
          const node = document.querySelector(${query});
          const isTextField = node instanceof HTMLTextAreaElement ||
            (node instanceof HTMLInputElement && ["text","search","tel","url","email"].includes(node.type));
          if (!isTextField || node.readOnly || node.matches(":disabled") || !node.getClientRects().length ||
              /password|one-time-code|^cc-/.test(node.autocomplete)) return false;
          node.focus();
          if (document.activeElement !== node) return false;
          node.select();
          return true;
        })()`,
          tab,
          before,
          undefined,
          actionGuard,
          markDispatched,
        );
        if (!focused) throw notAllowed();
        await assertDocument(tab, before);
        dispatch?.();
        if (entry.text)
          await send("Input.insertText", { text: entry.text }, tab.session, markDispatched);
        else {
          await send(
            "Input.dispatchKeyEvent",
            { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
            tab.session,
            markDispatched,
          );
          await send(
            "Input.dispatchKeyEvent",
            { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
            tab.session,
          );
        }
        const verified = await evaluate(
          `document.querySelector(${query}) === document.activeElement && document.activeElement.value === ${JSON.stringify(entry.text)}`,
          tab,
          before,
        );
        return { value: { dispatched: true, verified: verified === true } };
      }
      case "capture_screenshot": {
        const tab = await active();
        const before = expected ?? (await frame(tab));
        await assertDocument(tab, before);
        visualFrame = undefined;
        const metrics = await layout(tab, before);
        const { data } = await send<{ data: string }>(
          "Page.captureScreenshot",
          { format: "png", fromSurface: true, captureBeyondViewport: false },
          tab.session,
        );
        await assertDocument(tab, before);
        if (!data || data.length > maxPngBase64)
          throw new DesktopToolError("computer_screenshot_invalid");
        const header = Buffer.from(data.slice(0, 36), "base64");
        const id = randomUUID().replaceAll("-", "");
        const viewport =
          before.loaderId &&
          metrics.scale === 1 &&
          header.length >= 24 &&
          header.toString("ascii", 12, 16) === "IHDR" &&
          JSON.stringify(await layout(tab, before)) === JSON.stringify(metrics)
            ? projectBrowserViewport({
                id,
                width: metrics.w,
                height: metrics.h,
                imageWidth: header.readUInt32BE(16),
                imageHeight: header.readUInt32BE(20),
              })
            : undefined;
        if (viewport)
          visualFrame = { id, tab, frame: before, layout: metrics, expires: Date.now() + 60_000 };
        return {
          value: { attached: true, tab_id: tab.id, ...(viewport && { viewport }) },
          image: `data:image/png;base64,${data}`,
          ...(before.loaderId && {
            screenKey: JSON.stringify([
              "dedicated",
              options.sessionId,
              tab.id,
              tab.session,
              before.id,
              before.loaderId,
              before.url,
            ]),
          }),
        };
      }
    }
  }
  return {
    actionTarget,
    execute,
    dialogState,
    rememberApprovedPage,
    handoff,
    close: pipe.close,
    exited: pipe.exited,
  };
}
