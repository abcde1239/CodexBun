type Selection = { start: number; end: number };
type Trigger = "@" | "$" | "/";
type Token = Selection & { trigger: Trigger; query: string };

export function findComposerToken(
  text: string,
  { start, end }: Selection,
  editing = false,
): Token | null {
  if (start !== end || (!editing && text[end] && !/\s/u.test(text[end]))) return null;
  const before = text.slice(0, end);
  const slash =
    (editing ? /(?:^|[\s\p{Script=Han}])\/([\p{L}\p{N}-]{0,96})$/u.exec(before) : null) ??
    /(?:^|\n)[\t ]*\/([\p{L}\p{N}-]{0,96})$/u.exec(before);
  const match =
    slash ?? /(?:^|[\s\p{Script=Han}，。！？：([{"'`])[@＠$]([^\s@＠$]{0,96})$/u.exec(before);
  if (!match) return null;
  const query = match[1];
  const triggerStart = end - query.length - 1;
  return {
    start: triggerStart,
    end,
    query,
    trigger: text[triggerStart] === "＠" ? "@" : (text[triggerStart] as Trigger),
  };
}

const commandOrder = [
  "mcp",
  "side",
  "pet",
  "usage",
  "sketch",
  "plan",
  "review",
  "model",
  "reasoning",
  "new",
  "status",
  "rename",
  "pin",
  "archive",
];

function commandRank(command: string) {
  const index = commandOrder.indexOf(command);
  return index === -1 ? commandOrder.length : index;
}

/** Rank bare names without filtering or reordering uncatalogued ties. */
export function compareComposerCommands(a: string, b: string, query: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  const match = query.toLowerCase();
  const exactOrder = Number(right === match) - Number(left === match);
  return exactOrder || commandRank(left) - commandRank(right);
}

/**
 * Keep one search in flight and queue only the most recent request.
 * Replacing or cancelling queued work rejects its promise without stopping the active load.
 */
export function createComposerSearchQueue<T>() {
  type Search = {
    load: () => Promise<T>;
    resolve: (value: T) => void;
    reject: (reason: unknown) => void;
  };
  let active = false;
  let pending: Search | undefined;

  async function start(search: Search) {
    active = true;
    try {
      search.resolve(await search.load());
    } catch (error) {
      search.reject(error);
    } finally {
      active = false;
      const next = pending;
      pending = undefined;
      if (next) void start(next);
    }
  }

  function cancelPending(): void {
    const cancelled = pending;
    pending = undefined;
    cancelled?.reject(new Error("Composer search cancelled"));
  }

  return {
    run(load: () => Promise<T>): Promise<T> {
      return new Promise((resolve, reject) => {
        const search = { load, resolve, reject };
        if (!active) {
          void start(search);
          return;
        }
        cancelPending();
        pending = search;
      });
    },
    cancelPending,
  };
}
