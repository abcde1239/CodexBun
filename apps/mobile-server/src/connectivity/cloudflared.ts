import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import {
  endpointStates,
  type PublicEndpointFailure,
  type PublicEndpointProvider,
} from "./publicEndpoint.ts";

export function findCloudflared(configured: string | undefined) {
  if (configured) return Bun.which(configured);
  if (process.platform !== "win32") return Bun.which("cloudflared");
  // The official MSI can finish before a running installer sees the new PATH.
  const candidates = [
    "D:/DevSetup/Cloudflare/cloudflared.exe",
    "cloudflared.exe",
    ...[process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]
      .filter((dir): dir is string => Boolean(dir))
      .map((dir) => join(dir, "cloudflared", "cloudflared.exe")),
  ];
  for (const candidate of candidates) {
    const path = Bun.which(candidate);
    if (path) return path;
  }
  return null;
}

const childEnvironment =
  /^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|PROGRAMFILES(?:\(X86\))?|COMSPEC|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_(?:FILE|DIR))$/i;

export function cloudflaredEndpoint({ allocationMs = 60000, registrationMs = 60000 } = {}) {
  return {
    open(localOrigin, signal) {
      signal.throwIfAborted();
      const state = endpointStates({
        lifecycle: "open",
        publicOrigin: null,
        registration: "pending",
        probe: "unconfirmed",
      });
      let stop = () => Promise.resolve();
      const lease = {
        ownership: "managed" as const,
        states: state.states,
        release() {
          state.set({ ...state.current(), lifecycle: "closed" });
          return stop();
        },
      };
      function fail(failure: PublicEndpointFailure) {
        const current = state.current();
        state.set({
          ...current,
          lifecycle: "failed",
          registration: current.registration === "registered" ? "lost" : current.registration,
          probe: "unconfirmed",
          failure,
        });
      }
      const executable = findCloudflared(process.env.CLOUDFLARED_PATH);
      if (!executable) {
        fail("unavailable");
        return lease;
      }
      // The child has no access to the desktop bridge secret or the service configuration.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => childEnvironment.test(key)),
      );
      const child = (() => {
        try {
          return spawn(executable, ["tunnel", "--no-autoupdate", "--url", localOrigin], {
            env,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          });
        } catch {
          fail("unavailable");
        }
      })();
      if (!child) return lease;

      let rateLimited = false;
      let exited = false;
      let didClose = false;
      let stopping = false;
      let settleClose: () => void;
      const closed = new Promise<void>((resolve) => (settleClose = resolve));
      const connections = new Set<string>();
      const readers = [child.stdout, child.stderr].map((input) => createInterface({ input }));
      const allocation = setTimeout(() => {
        fail(rateLimited ? "rate-limited" : "allocation-timeout");
        void stop();
      }, allocationMs);
      let registration: ReturnType<typeof setTimeout> | undefined;
      let escalation: ReturnType<typeof setTimeout> | undefined;
      let releaseDeadline: ReturnType<typeof setTimeout> | undefined;
      const killOnExit = () => {
        if (!exited) child.kill("SIGKILL");
      };
      process.once("exit", killOnExit);
      function clearDeadlines() {
        clearTimeout(allocation);
        clearTimeout(registration);
      }
      stop = () => {
        clearDeadlines();
        if (!stopping && !didClose) {
          stopping = true;
          if (!exited) child.kill();
          escalation = setTimeout(killOnExit, 1000);
          // An inherited pipe can outlast the child. Stop waiting after the forced stop.
          releaseDeadline = setTimeout(() => {
            for (const reader of readers) reader.close();
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            settleClose();
          }, 1250);
        }
        return closed;
      };
      function observe(line: string) {
        const current = state.current();
        if (current.lifecycle !== "open") return;
        if (!current.publicOrigin && /\b429\b|too many requests/i.test(line)) rateLimited = true;
        // One edge can fail while other connections still serve the same origin.
        const index = line.match(/\bconnIndex=(\d+)\b|"connIndex"\s*:\s*(\d+)/);
        const connection = index?.[1] ?? index?.[2] ?? "unindexed";
        if (/\bRegistered tunnel connection\b/.test(line)) connections.add(connection);
        if (
          /\b(?:Unregistered tunnel connection|Retrying connection|Connection terminated|Serve tunnel error)\b/.test(
            line,
          )
        )
          connections.delete(connection);
        const publicOrigin =
          current.publicOrigin ??
          line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|["|]|$)/i)?.[0] ??
          null;
        const nextRegistration =
          publicOrigin && connections.size
            ? "registered"
            : current.registration === "registered" || current.registration === "lost"
              ? "lost"
              : "pending";
        if (publicOrigin !== current.publicOrigin) {
          clearTimeout(allocation);
          if (nextRegistration !== "registered") {
            registration = setTimeout(() => {
              fail("registration-timeout");
              void stop();
            }, registrationMs);
          }
        }
        if (nextRegistration === "registered") clearTimeout(registration);
        if (publicOrigin !== current.publicOrigin || nextRegistration !== current.registration) {
          state.set({
            ...current,
            publicOrigin,
            registration: nextRegistration,
            probe: "unconfirmed",
          });
        }
      }
      for (const reader of readers) reader.on("line", observe);
      child.once("exit", () => {
        exited = true;
      });
      child.on("error", () => {
        fail("unavailable");
        void stop();
      });
      // Close follows stdout/stderr drainage, including the CLI's final provisioning error.
      child.once("close", () => {
        didClose = true;
        exited = true;
        clearDeadlines();
        clearTimeout(escalation);
        clearTimeout(releaseDeadline);
        process.removeListener("exit", killOnExit);
        for (const reader of readers) reader.close();
        fail(rateLimited && !state.current().publicOrigin ? "rate-limited" : "process-exited");
        settleClose();
      });
      return lease;
    },
  } satisfies PublicEndpointProvider;
}
