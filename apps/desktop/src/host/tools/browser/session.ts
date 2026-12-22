import { computerExecutionDeadline } from "../../platform/computer/executionDeadline.ts";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  ComputerObservation,
  DesktopToolError,
  desktopToolErrorMessage,
  isComputerAuthorizationBlocked,
  type ComputerScreen,
} from "../../platform/toolContract.ts";
import type { ComputerActionGuard } from "../computer/windowRequest.ts";
import { effectOutcome } from "../observation/outcome.ts";
import { changed, DialogPaused, DocumentReplaced, invalid, notAllowed, stopped } from "./errors.ts";
import { openBrowser } from "./page.ts";
import {
  assertedCurrentTab,
  isDialogAction,
  isPageObservation,
  isPointerInput,
  pageOrigin,
  type ActionName,
  type BrowserAction,
  type BrowserApprovals,
  type DedicatedBrowserRequest,
} from "./protocol.ts";

const maxLiveSessions = 4;
const maxSessionNames = 16;
const maxTextBytes = 16_384;

function observationEnd(actions: readonly BrowserAction[], first: number) {
  let end = first;
  while (end < actions.length && isPageObservation(actions[end]!)) end++;
  return end;
}

function launchPlan(actions: readonly BrowserAction[]) {
  const first = actions[0]!;
  if (first.action === "new_tab" || first.action === "goto_url")
    return { end: observationEnd(actions, 1), origin: pageOrigin(first.url) };
  if (first.action === "list_tabs") return { end: 1, origin: undefined };
  if (first.action === "page_info") throw new DesktopToolError("browser_no_selected_page");
  // No tab is selected until an explicit navigation. Do not request launch for
  // a command that needs a document before it can run.
  throw notAllowed();
}

type Session = {
  headed: boolean;
  profile: "fresh" | "saved";
  controller: AbortController;
  exited: AbortSignal;
  browser: ReturnType<typeof openBrowser>;
  running: boolean;
  screenEpoch: number;
  needsObservation?: true;
  uncertainDialogId?: string;
  attemptedScript?: true;
};

function canObserveOrResolve(entry: BrowserAction, uncertainDialogId?: string) {
  return (
    isPageObservation(entry) ||
    entry.action === "list_tabs" ||
    entry.action === "dialog_info" ||
    (entry.action === "handle_dialog" && entry.dialog_id !== uncertainDialogId)
  );
}

export function createBrowser() {
  const sessions = new Map<string, Session>();
  const allocated = new Set<string>();
  let lastSession: Session | undefined;
  let closed = false;
  let closing = Promise.resolve();
  return {
    async call(
      request: DedicatedBrowserRequest,
      signal: AbortSignal,
      approvals: BrowserApprovals,
    ): Promise<ComputerObservation> {
      if (closed || signal.aborted) throw stopped();
      const first = request.actions[0]!;
      const profile = request.profile ?? "fresh";
      const handoff = first.action === "handoff" ? first : undefined;
      let session = sessions.get(request.session);
      if (handoff && (!approvals.confirmHandoff || !session?.headed)) throw notAllowed();
      let startup:
        | (ReturnType<typeof launchPlan> & { guard: void | ComputerActionGuard; tabId?: string })
        | undefined;
      if (!session) {
        if (allocated.has(request.session)) return expiredSession(request.session);
        if (assertedCurrentTab(first) !== undefined) throw changed();
        const plan = launchPlan(request.actions);
        if (sessions.size >= maxLiveSessions || allocated.size >= maxSessionNames)
          throw new DesktopToolError("busy");
        if (
          profile === "saved" &&
          [...sessions.values()].some((entry) => entry.profile === "saved")
        )
          throw new DesktopToolError("busy");
        const headed = request.headed ?? false;
        const guard = await approvals.launch(
          { profile, headed, session: request.session },
          request.actions.slice(0, plan.end),
          plan.origin,
          signal,
        );
        startup = { ...plan, guard };
        signal.throwIfAborted();
        guard?.();
        if (closed) throw stopped();
        if (
          allocated.has(request.session) ||
          sessions.size >= maxLiveSessions ||
          allocated.size >= maxSessionNames ||
          (profile === "saved" && [...sessions.values()].some((entry) => entry.profile === "saved"))
        )
          throw new DesktopToolError("busy");
        allocated.add(request.session);
        const controller = new AbortController();
        const exited = new AbortController();
        const settings = { headed, profile, sessionId: randomUUID() };
        approvals.releaseDispatchTracking?.();
        session = {
          exited: exited.signal,
          headed,
          profile,
          controller,
          browser: approvals.markDispatched
            ? openBrowser(settings, controller.signal, approvals.markDispatched)
            : openBrowser(settings, controller.signal),
          running: false,
          screenEpoch: 0,
        };
        sessions.set(request.session, session);
        const retire = () => {
          sessions.delete(request.session);
          // Cancel pending approvals without masking the receipt of an already dispatched input.
          exited.abort();
        };
        void session.browser.then(
          (instance) => instance.exited.then(retire),
          () => sessions.delete(request.session),
        );
      }
      const active = session;
      const settings = { profile: active.profile, headed: active.headed };
      if (
        (request.headed !== undefined && request.headed !== active.headed) ||
        (request.profile !== undefined && request.profile !== active.profile)
      )
        throw invalid();
      if (active.controller.signal.aborted) return expiredSession(request.session);
      if (active.running) throw new DesktopToolError("busy");
      if (
        active.needsObservation &&
        !(first.action === "select_tab" && request.actions.length === 1) &&
        !request.actions.every((entry) => canObserveOrResolve(entry, active.uncertainDialogId))
      )
        throw notAllowed();
      active.running = true;
      if (lastSession !== active) active.screenEpoch++;
      lastSession = active;
      const stop = () => active.controller.abort();
      const workflowBudget = first.action === "workflow" ? new AbortController() : undefined;
      const deadline = computerExecutionDeadline(100_000);
      const lifetime = AbortSignal.any([
        signal,
        active.controller.signal,
        deadline.signal,
        ...(workflowBudget ? [workflowBudget.signal] : []),
      ]);
      let budgetTimer: ReturnType<typeof setTimeout> | undefined;
      let inFlight = !!startup;
      const abortNative = () => {
        if (inFlight) stop();
      };
      lifetime.addEventListener("abort", abortNative, { once: true });
      let index = 0;
      let groupPreflight = false;
      let dispatched = false;
      let dispatchGuard: ComputerActionGuard | undefined;
      let uncertain = false;
      let skipped: ActionName | undefined;
      let skippedAfterWait = false;
      let image: string | undefined;
      let screenKey: string | undefined;
      let switchedAfterCapture = false;
      let switched = false;
      const results: { action: ActionName; value: unknown }[] = [];
      try {
        const browser = await active.browser;
        if (lifetime.aborted || active.controller.signal.aborted) throw stopped();
        if (handoff) {
          inFlight = true;
          if (active.attemptedScript) throw stopped();
          approvals.releaseDispatchTracking?.();
          await browser.handoff(handoff.tab_id, lifetime, approvals.confirmHandoff!);
          lifetime.throwIfAborted();
          active.screenEpoch++;
          active.needsObservation = true;
          return observe(
            true,
            request.session,
            [{ action: "handoff", value: { status: "resumed", do_not_replay: true } }],
            undefined,
            undefined,
            settings,
            "reset",
          );
        }
        for (; index < request.actions.length;) {
          if (lifetime.aborted || active.controller.signal.aborted) throw stopped();
          const action = request.actions[index]!;
          const standaloneSelection =
            action.action === "select_tab" && request.actions.length === 1;
          if (
            active.needsObservation &&
            !standaloneSelection &&
            !canObserveOrResolve(action, active.uncertainDialogId)
          ) {
            skipped = action.action;
            break;
          }
          const end = isPageObservation(action)
            ? observationEnd(request.actions, index)
            : index + 1;
          const entries = request.actions.slice(index, end);
          groupPreflight = entries.length > 1;
          inFlight = true;
          const { binding, expected, origin, expectedDialog } = await browser.actionTarget(
            entries,
            { standaloneSelection, needsObservation: active.needsObservation },
          );
          inFlight = false;
          // The launch approval covers only the named destination in the tab it opened.
          // Redirects and replacement tabs require an independently checked approval.
          const startupApproved =
            startup &&
            index < startup.end &&
            (index === 0 ||
              (startup.tabId !== undefined &&
                binding?.target.id === startup.tabId &&
                origin === startup.origin));
          if (active.exited.aborted) throw stopped();
          const guard = startupApproved
            ? startup!.guard
            : await deadline.run(() =>
                approvals.action(
                  { ...settings, session: request.session },
                  entries,
                  binding,
                  AbortSignal.any([lifetime, active.exited]),
                ),
              );
          lifetime.throwIfAborted();
          if (active.exited.aborted) throw stopped();
          for (; index < end; index++) {
            inFlight = true;
            await binding?.revalidate();
            lifetime.throwIfAborted();
            guard?.();
            groupPreflight = false;
            const entry = request.actions[index]!;
            if (
              entry.action === "select_tab" ||
              entry.action === "new_tab" ||
              entry.action === "goto_url"
            ) {
              // A transition may already have started when execute reports an error.
              active.screenEpoch++;
              switched = true;
              if (image) switchedAfterCapture = true;
            }
            if (entry.action === "js") active.attemptedScript = true;
            dispatched = false;
            dispatchGuard = guard || undefined;
            if (workflowBudget)
              budgetTimer = setTimeout(() => workflowBudget.abort(), 20_000).unref();
            approvals.releaseDispatchTracking?.();
            const checkAction = () => {
              lifetime.throwIfAborted();
              guard?.();
            };
            const result = await browser.execute(
              entry,
              expected,
              expectedDialog,
              checkAction,
              () => {
                checkAction();
                dispatched = true;
              },
              entry.action === "select_tab" ? binding?.revalidate : undefined,
              approvals.markDispatched,
            );
            guard?.();
            if (lifetime.aborted || active.controller.signal.aborted) throw stopped();
            let unverifiedNavigation = false;
            if (entry.action === "new_tab" || entry.action === "goto_url") {
              const navigation = result.value as { tab_id?: string; url?: string };
              unverifiedNavigation = navigation.url === undefined;
              if (unverifiedNavigation) active.needsObservation = true;
              if (startup && index === 0 && navigation.url !== undefined)
                startup.tabId = navigation.tab_id;
              await browser.rememberApprovedPage(
                navigation.url === undefined ? undefined : pageOrigin(entry.url),
              );
            } else if (
              origin &&
              entry.action !== "wait_for_element" &&
              entry.action !== "workflow"
            ) {
              await browser.rememberApprovedPage(origin);
            }
            inFlight = false;
            guard?.();
            if (lifetime.aborted || active.controller.signal.aborted) throw stopped();
            const unverifiable =
              entry.action === "fill_input" &&
              (result.value as { verified?: unknown }).verified !== true;
            const pointerInput = isPointerInput(entry);
            if (pointerInput || binding?.oneShot) active.needsObservation = true;
            const value =
              pointerInput || unverifiable || unverifiedNavigation
                ? { ...(result.value as Record<string, unknown>), ...unverifiedOutcome() }
                : result.value;
            results.push({ action: entry.action, value: boundedResult(value) });
            if (unverifiable) {
              uncertain = true;
              active.needsObservation = true;
              break;
            }
            if (result.image) {
              image = result.image;
              screenKey =
                result.screenKey && JSON.stringify([active.screenEpoch, result.screenKey]);
            }
            if (!isDialogAction(entry) && browser.dialogState()) throw new DialogPaused();
            dispatched = false;
            if (
              entry.action === "wait_for_element" &&
              (result.value as { status?: unknown }).status === "timeout" &&
              index + 1 < request.actions.length
            ) {
              index++;
              skipped = request.actions[index]!.action;
              skippedAfterWait = true;
              break;
            }
            if (
              entry.action === "page_info" ||
              entry.action === "extract" ||
              entry.action === "capture_screenshot"
            ) {
              active.needsObservation = undefined;
              active.uncertainDialogId = undefined;
            }
          }
          if (uncertain || skipped) break;
        }
        const discardImage = uncertain || (!!skipped && switchedAfterCapture);
        return observe(
          !uncertain && !skipped,
          request.session,
          results,
          discardImage ? undefined : image,
          undefined,
          uncertain
            ? {
                ...settings,
                interrupted_action: request.actions[index]?.action,
                ...unverifiedOutcome(),
              }
            : skipped
              ? {
                  ...settings,
                  skipped_action: skipped,
                  ...(skippedAfterWait && {
                    skipped_actions: request.actions.slice(index).map(({ action }) => action),
                  }),
                  guidance: skippedAfterWait
                    ? "The element wait timed out. The remaining actions were not attempted."
                    : "This action was not attempted. Read or capture the current page first.",
                }
              : settings,
          screenKey && !discardImage
            ? { key: screenKey, resetAfter: switchedAfterCapture }
            : switched
              ? "reset"
              : undefined,
        );
      } catch (error) {
        if (handoff) {
          stop();
          const timer = new AbortController();
          try {
            await Promise.race([
              active.browser.then(
                (browser) => browser.exited,
                () => {},
              ),
              delay(4_500, undefined, { signal: timer.signal, ref: false }),
            ]);
          } finally {
            timer.abort();
          }
          throw stopped();
        }
        if (lifetime.aborted || active.controller.signal.aborted) {
          abortNative();
          throw stopped();
        }
        if (active.exited.aborted && !dispatched) throw stopped();
        if (isComputerAuthorizationBlocked(error)) throw error;
        if (dispatched) dispatchGuard?.();
        const interrupted = request.actions[index];
        const interruptedAction = interrupted?.action;
        const dialogDeliveryUnknown = dispatched && interrupted?.action === "handle_dialog";
        if (dialogDeliveryUnknown) active.uncertainDialogId = interrupted.dialog_id;
        if (error instanceof DialogPaused) {
          if (dispatched) active.needsObservation = true;
          const browser = await active.browser;
          return observe(
            false,
            request.session,
            results,
            undefined,
            undefined,
            {
              ...settings,
              paused: true,
              dialog: browser.dialogState() ?? null,
              interrupted_action: request.actions[index]?.action,
              ...unverifiedOutcome(
                "A dialog interrupted the action. Only the current dialog state is available until it is resolved.",
              ),
            },
            switched ? "reset" : undefined,
          );
        }
        if (dispatched) {
          active.needsObservation = true;
          return observe(
            false,
            request.session,
            results,
            undefined,
            undefined,
            {
              ...settings,
              interrupted_action: interruptedAction,
              ...unverifiedOutcome(
                dialogDeliveryUnknown
                  ? "Check the current dialog with dialog_info. Do not repeat the previous action."
                  : undefined,
              ),
            },
            "reset",
          );
        }
        // A stale read is not a broken pipe. Discard the result and require a new
        // observation with its own authorization before permitting input.
        if (
          error instanceof DocumentReplaced &&
          request.actions.length === 1 &&
          interruptedAction === "page_info"
        ) {
          active.needsObservation = true;
          active.screenEpoch++;
          throw changed();
        }
        if (!(error instanceof DesktopToolError)) {
          stop();
          throw new DesktopToolError("unavailable");
        }
        if (
          lifetime.aborted ||
          active.controller.signal.aborted ||
          error.code === "computer_stopped"
        ) {
          stop();
          throw stopped();
        }
        if (results.length)
          return observe(
            false,
            request.session,
            results,
            undefined,
            desktopToolErrorMessage(error.code) ?? desktopToolErrorMessage("unavailable"),
            {
              ...settings,
              // Shared preflight can reject any member before the first read starts.
              ...(!groupPreflight && { interrupted_action: interruptedAction }),
              skipped_actions: request.actions
                .slice(groupPreflight ? index : index + 1)
                .map(({ action }) => action),
              do_not_replay: true,
            },
            switched ? "reset" : undefined,
          );
        throw error;
      } finally {
        deadline.dispose();
        clearTimeout(budgetTimer);
        active.running = false;
        lifetime.removeEventListener("abort", abortNative);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      const exits = Array.from(sessions.values(), ({ controller, browser }) => {
        controller.abort();
        return browser.then(
          (instance) => instance.close(),
          () => {},
        );
      });
      sessions.clear();
      allocated.clear();
      closing = Promise.all(exits).then(() => {});
    },
    whenClosed: () => closing,
  };
}

function unverifiedOutcome(
  guidance = "If the original page is still available, a fresh read can show its current state. The previous action may already have taken effect.",
) {
  return effectOutcome("unverified", { guidance });
}

function expiredSession(session: string) {
  return observe(false, session, [], undefined, undefined, {
    status: "session_expired",
    do_not_replay: true,
    guidance:
      "The original Chrome session is closed. Use a new session name for a fresh task; do not replay the interrupted action.",
  });
}

function boundedResult(value: unknown): unknown {
  if (value === undefined) return null;
  const json = JSON.stringify(value);
  return Buffer.byteLength(json) <= maxTextBytes
    ? value
    : { truncated: true, preview: json.slice(0, 2000) };
}

function observe(
  success: boolean,
  session: string,
  results: { action: ActionName; value: unknown }[],
  image?: string,
  error?: string,
  details?: Record<string, unknown>,
  screen?: ComputerScreen,
) {
  const text = JSON.stringify({
    success,
    session,
    results: image
      ? results
      : results.map((result) =>
          result.action === "capture_screenshot"
            ? { ...result, value: { ...(result.value as object), attached: false } }
            : result,
        ),
    ...(error && { error }),
    ...details,
  });
  if (Buffer.byteLength(text) > 120_000) throw stopped();
  return new ComputerObservation(text, image, screen);
}
