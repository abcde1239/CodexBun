export interface PublicEndpointProvider {
  /** The signal cancels opening and cleans up partial resources. After handoff, use release(). */
  open(
    localOrigin: string,
    signal: AbortSignal,
  ): PublicEndpointLease | Promise<PublicEndpointLease>;
}

export interface PublicEndpointLease {
  readonly ownership: "external" | "managed";
  /** Yields the current snapshot first, then changes until the lease closes or fails. */
  states(): AsyncIterable<PublicEndpointState>;
  /** Idempotent. Stops local monitoring and releases only resources owned by this lease. */
  release(): Promise<void>;
}

export type PublicEndpointFailure =
  | "unavailable"
  | "rate-limited"
  | "allocation-timeout"
  | "registration-timeout"
  | "process-exited";

export interface PublicEndpointState {
  readonly lifecycle: "open" | "failed" | "closed";
  /** An allocated or configured HTTPS origin, even before it can serve traffic. */
  readonly publicOrigin: string | null;
  readonly registration: "pending" | "registered" | "lost" | "not-applicable";
  /** Reachability requires a probe of the intended local service through the public origin. */
  readonly probe: "unconfirmed" | "reachable" | "limited" | "unreachable" | "unexpected";
  readonly failure?: PublicEndpointFailure;
}

/** Owns subscriptions, while the provider owns the resources behind the snapshots. */
export function endpointStates(initial: PublicEndpointState) {
  let current = Object.freeze(initial);
  const listeners = new Set<(value: PublicEndpointState) => void>();
  return {
    current: () => current,
    set(value: PublicEndpointState) {
      if (current.lifecycle !== "open") return;
      current = Object.freeze(value);
      for (const listener of listeners) listener(current);
      if (current.lifecycle !== "open") listeners.clear();
    },
    states: (): AsyncIterable<PublicEndpointState> => {
      return {
        [Symbol.asyncIterator]() {
          const pending = [current];
          const waiting: ((result: IteratorResult<PublicEndpointState>) => void)[] = [];
          let finished = false;
          const done = { done: true, value: undefined } as const;
          function update(value: PublicEndpointState) {
            const resolve = waiting.shift();
            if (!resolve) pending.push(value);
            else {
              resolve({ done: false, value });
              if (value.lifecycle !== "open") finish();
            }
          }
          function finish() {
            finished = true;
            for (const resolve of waiting.splice(0)) resolve(done);
          }
          if (current.lifecycle === "open") listeners.add(update);
          return {
            async next() {
              const value = pending.shift();
              if (value) {
                if (value.lifecycle !== "open") finish();
                return { done: false, value };
              }
              if (finished) return done;
              return new Promise<IteratorResult<PublicEndpointState>>((resolve) => {
                waiting.push(resolve);
              });
            },
            async return() {
              listeners.delete(update);
              pending.length = 0;
              finish();
              return done;
            },
          };
        },
      };
    },
  };
}
