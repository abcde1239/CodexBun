import type { DesktopRPC } from "@shared/desktopRpc.ts";
import type { createConcurrentWindowWorkspace } from "../../../workspace/lanes/concurrentWindowWorkspace.ts";

type Requests = DesktopRPC["bun"]["requests"];
export type DesktopRequests = {
  [Name in keyof Requests]: (
    params: Requests[Name]["params"],
  ) => Requests[Name]["response"] | Promise<Requests[Name]["response"]>;
};

export type WindowWorkspace = ReturnType<typeof createConcurrentWindowWorkspace>;
