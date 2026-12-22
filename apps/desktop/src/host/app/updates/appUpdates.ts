import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { readSignedRelease } from "../../../../../../packages/update-protocol/node.ts";
import {
  feedLimit,
  interval,
  newer,
  type Release,
} from "../../../../../../packages/update-protocol/index.ts";
import type { UpdateAction, UpdateState, UpdateMode } from "../../../shared/app/appUpdates.ts";
import {
  fetchEnvelope,
  ReleaseRequestError,
  stageInstaller,
  verifiedInstaller,
} from "../../platform/windows/updates/download.ts";

type Operation = "check" | "restore" | "download" | "reveal" | "install";
const isMode = (value: unknown): value is UpdateMode =>
  value === "manual" || value === "download" || value === "notify";
export function createAppUpdates(options: {
  userData: string;
  version: string;
  enabled: boolean;
  reveal: (path: string) => void;
  installation?: {
    confirm(version: string): Promise<boolean>;
    launch(path: string): Promise<void>;
    quit(): void;
  };
  driver?: {
    inspect(signal: AbortSignal): Promise<{ installed: string; target?: string } | undefined>;
    busy(): boolean;
    update(from: string, target: string, signal: AbortSignal): Promise<void>;
  };
  readEnvelope?: typeof fetchEnvelope;
  onChange?: () => void;
  notify?: (version: string, ready: boolean) => void;
}) {
  const directory = join(options.userData, "app-updates");
  const preferences = join(directory, "state.json");
  const state: UpdateState = { phase: options.enabled ? "idle" : "disabled", mode: "notify" };
  let next = 0;
  let notified = "";
  let initialized = false;
  let envelope: string | undefined;
  let release: Release | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: AbortController | undefined;
  let closed = false,
    started = false;
  function initialize(restore: boolean) {
    if (initialized || !options.enabled) return;
    initialized = true;
    try {
      const saved = JSON.parse(readFileSync(preferences, "utf8"));
      if (typeof saved.notified === "string") notified = saved.notified;
      if (isMode(saved.mode)) state.mode = saved.mode;
      if (
        Number.isSafeInteger(saved.checkedAt) &&
        saved.checkedAt > 0 &&
        saved.checkedAt <= Date.now()
      )
        state.checkedAt = saved.checkedAt;
      if (Number.isSafeInteger(saved.next) && saved.next <= Date.now() + interval)
        next = saved.next;
      if (
        state.checkedAt &&
        Date.now() - state.checkedAt < interval &&
        typeof saved.envelope === "string" &&
        saved.envelope.length <= feedLimit
      )
        envelope = saved.envelope;
    } catch {
      /* First launch or invalid preferences: never install from disk alone. */
    }
    if (restore && envelope) begin("restore");
  }
  function save(mode = state.mode) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      preferences + ".tmp",
      JSON.stringify({ mode, checkedAt: state.checkedAt, next, notified, envelope }),
    );
    renameSync(preferences + ".tmp", preferences);
  }
  function changed() {
    try {
      options.onChange?.();
    } catch {
      /* The webview may already be closed. */
    }
  }
  let driverOperation: AbortController | undefined;
  async function driverAction(target?: string) {
    const driver = options.driver;
    const offer = state.driver;
    if (!driver || !options.enabled || closed || driverOperation) return;
    if (target !== undefined && (!offer || !target || target !== offer.target || running)) return;
    const owner = (driverOperation = new AbortController());
    try {
      if (target && offer) {
        if (driver.busy()) {
          state.driver = { ...offer, error: "busy" };
          return;
        }
        state.driver = { ...offer, updating: true, error: undefined };
        changed();
        await driver.update(offer.installed, target, owner.signal);
        owner.signal.throwIfAborted();
      }
      const result = await driver.inspect(owner.signal);
      owner.signal.throwIfAborted();
      if (target && result?.installed !== target) throw Error("Driver update not confirmed");
      state.driver = result;
    } catch {
      if (!closed && offer && target) state.driver = { ...offer, error: "failed" };
    } finally {
      driverOperation = undefined;
      if (!closed) changed();
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (closed || !started || !options.enabled || state.mode === "manual" || running) return;
    timer = setTimeout(() => begin("check", true), Math.max(60_000, next - Date.now()));
    timer.unref?.();
  }
  async function run(action: Operation, signal: AbortSignal, background: boolean) {
    if (action === "check" || action === "restore") {
      // Restoring is local only. Neither the saved version nor the file is trusted.
      const raw =
        action === "restore" ? envelope : await (options.readEnvelope ?? fetchEnvelope)(signal);
      if (!raw) throw Error("Missing release");
      const result = await readSignedRelease(raw);
      signal.throwIfAborted();
      release = newer(result.windows.version, options.version) ? result : undefined;
      envelope = release ? raw : undefined;
      if (action === "check") {
        state.checkedAt = Date.now();
        next = state.checkedAt + interval;
        try {
          save();
        } catch {
          // Cache persistence is optional; mode changes and installer writes are not.
          console.warn("[updates] Could not persist verified release cache");
        }
      }
      if (!release) {
        state.phase = "latest";
        return;
      }
      state.version = release.windows.version;
    }
    if (!release) throw Error("No update");
    const path = await verifiedInstaller(directory, release.windows, signal);
    signal.throwIfAborted();
    if (path) {
      if (action === "reveal") options.reveal(path);
      state.phase = "ready";
      if (action === "download" && !background) await install(signal);
      return;
    }
    if (action === "reveal") throw Error("Missing or invalid download");
    if (action === "download" || (action === "check" && state.mode === "download")) {
      state.phase = "downloading";
      state.progress = 0;
      changed();
      await stageInstaller(directory, release, signal, (value) => {
        if (!signal.aborted && state.progress !== value) {
          state.progress = value;
          changed();
        }
      });
      signal.throwIfAborted();
      state.phase = "ready";
      delete state.progress;
      if (!background) await install(signal);
    } else state.phase = "available";
  }
  async function install(signal: AbortSignal) {
    const installation = options.installation;
    if (!installation || !release || signal.aborted) return;
    state.phase = "installing";
    changed();
    if (!(await installation.confirm(release.windows.version))) {
      state.phase = "ready";
      return;
    }
    signal.throwIfAborted();
    // The file may have changed while the confirmation dialog was open.
    const path = await verifiedInstaller(directory, release.windows, signal);
    signal.throwIfAborted();
    if (!path) throw Error("Missing or invalid download");
    await installation.launch(path);
    installation.quit();
  }
  function begin(action: Operation, background = false) {
    if (running || closed || !options.enabled) return;
    if (state.driver?.updating) {
      schedule();
      return;
    }
    if (action === "check" && !background) void driverAction();
    clearTimeout(timer);
    const owner = (running = new AbortController());
    if (action === "check") {
      release = undefined;
      delete state.version;
    }
    state.phase = action === "install" ? "installing" : "checking";
    delete state.progress;
    changed();
    const signal = owner.signal;
    const operation =
      action === "install"
        ? Promise.resolve().then(() => install(signal))
        : run(action, signal, background);
    void operation
      .then(() => {
        if (
          owner.signal.aborted ||
          !background ||
          state.mode === "manual" ||
          !state.version ||
          state.version === notified
        )
          return;
        try {
          options.notify?.(state.version, state.phase === "ready");
          notified = state.version;
          save();
        } catch {
          /* A desktop notification cannot invalidate a verified download. */
        }
      })
      .catch((error) => {
        if (owner.signal.aborted) return;
        if (action === "check") {
          const reason =
            error instanceof ReleaseRequestError
              ? error.message
              : error instanceof Error && error.name === "TimeoutError"
                ? "timeout"
                : state.phase === "downloading"
                  ? "download failed"
                  : "invalid or unavailable release";
          console.warn("[updates] Check failed:", reason);
        }
        delete state.progress;
        if (action === "restore") {
          state.phase = "idle";
          next = 0;
          envelope = undefined;
          release = undefined;
          delete state.version;
        } else {
          state.phase = "error";
          next = Date.now() + 60 * 60_000;
        }
        try {
          save();
        } catch {
          /* A failed preference write must not stop the host. */
        }
      })
      .finally(() => {
        if (owner === running) {
          running = undefined;
          changed();
          schedule();
        }
      });
  }
  return {
    start() {
      if (!started && !closed) {
        initialize(true);
        started = true;
        if (options.enabled) void driverAction();
        schedule();
      }
    },
    close() {
      closed = true;
      driverOperation?.abort();
      clearTimeout(timer);
      running?.abort();
    },
    request(command: UpdateAction): UpdateState {
      if (!closed && options.enabled) {
        initialize(command.action !== "check");
        if (command.action === "updateDriver") {
          if (typeof command.target === "string") void driverAction(command.target);
        } else if (command.action === "cancel" && state.phase === "downloading") {
          running?.abort();
          running = undefined;
          schedule();
          state.phase = "available";
          delete state.progress;
        } else if (command.action === "mode") {
          if (!isMode(command.mode)) throw Error("Invalid update preference");
          save(command.mode);
          state.mode = command.mode;
          if (state.phase === "available" && state.mode === "download") begin("download", true);
          else schedule();
        } else if (command.action === "check") begin("check");
        else if (command.action === "download" && state.phase === "available") begin("download");
        else if (command.action === "install" && state.phase === "ready" && options.installation)
          begin("install");
        else if (command.action === "reveal" && state.phase === "ready") begin("reveal");
      }
      return { ...state, driver: state.driver && { ...state.driver } };
    },
  };
}
