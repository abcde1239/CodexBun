import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  dailyChromeElementToken,
  dailyChromeList,
  dailyChromeSnapshot,
  type DailyChromeClient,
} from "../cua/cuaBrowserClient.ts";
import { classifyChromeProcesses } from "./cuaChromeInstall.ts";
import {
  dailyChromeLaunchTitle,
  openDailyChromeProfileWindow,
  resolveDailyChromeProfile,
  type DailyChromeProfileSelection,
} from "./dailyChromeProfiles.ts";

type Side = "left" | "right";
export type DailyChromePickerSelection = Side | number;
type Row = Record<string, unknown>;
type Anchor = { pid: number; window_id: number };
export type ChromeProfileSignIn = "signed_in" | "signed_out" | "unknown";
type Window = { anchor: Anchor; title: string };
type Card = { option: string; identity: string; token: string; frame: Box; side?: Side };
type ProfilePicker = { kind: "picker"; anchor: Anchor; cards: Card[]; revision?: number };
type WindowState =
  | ProfilePicker
  | { kind: "regular"; anchor: Anchor }
  | { kind: "pending" | "ambiguous" | "multiple_windows" };
export type ChromeLaunchRecovery =
  | { kind: "picker"; window?: Anchor; layout?: string }
  | { kind: "choose_window" }
  | { kind: "verify_profile_launch" }
  | { kind: "verify_selection"; window: Anchor };
export type DailyChromePickerObservation = Anchor & {
  candidates: { index: number; label: string; side?: Side }[];
};
type ChromeLaunchResult =
  | { status: "confirmed"; window: Anchor; message: string }
  | {
      status: "unconfirmed";
      message: string;
      recovery?: ChromeLaunchRecovery;
      picker?: DailyChromePickerObservation;
    };
type Box = { x: number; y: number; w: number; h: number };

const pickerTitle =
  /^(?:who[’']?s using chrome|who is using chrome|your chrome profiles|choose a profile|select a profile|pick a profile|谁在使用\s*chrome|谁正在使用\s*chrome|选择(?:一个)?(?:个人资料|个人档案)|選擇(?:一個)?(?:個人資料|設定檔)|你的\s*chrome\s*个人资料)[\s?？。！!]*$/iu;
const genericChromeTitle = /^Google Chrome$/iu;
// Chromium profiles_strings.grdp and google_chrome_strings.grd, with their zh-CN/zh-TW translations.
const accountMenu = /^(?:accounts and sync|账号和同步|帳戶與同步處理)(?:$|[,，])/iu;
const otherProfiles = /^(?:other chrome profiles|其他 chrome (?:个人资料|設定檔))$/iu;
const accountSignedIn =
  /^(?:sign out of chrome|sync is on|在 chrome 中退出账号|登出 chrome|同步功能已开启|同步功能已啟用|同步功能已開啟)$/iu;
const accountSignedOut = /^(?:sign in to chrome|登录 chrome|登入 chrome)$/iu;
const addressLabel =
  /^(?:address and search bar|search or enter (?:a )?(?:url|address)|地址和搜索栏|地址栏|网址和搜索栏|網址列|搜尋或輸入網址|搜索或输入网址)$/iu;
const privateLabel =
  /^(?:incognito(?: mode)?|guest(?: mode)?|无痕(?:模式)?|無痕(?:模式)?|訪客(?:模式)?|访客(?:模式)?)(?:[.!：:。！\s].*)?$/iu;
const menuLabel =
  /^(?:more actions|more options|profile options|profile menu|more (?:actions|options) for\s+\S.*|更多操作|更多选项|更多選項|个人资料选项|個人資料選項|.*的更多(?:操作|选项|選項))[\s.!。！]*$/iu;
const systemLabel =
  /^(?:guest(?: mode)?|browse as guest|add(?: a| new)?(?: chrome)?(?: profile)?|settings|show on startup|(?:以)?访客(?:身份浏览|模式)?|(?:以)?訪客(?:身分瀏覽|模式)?|添加(?:个人资料)?|新增(?:個人資料|設定檔)?|设置|設定|启动时显示|啟動時顯示)[\s.!。！]*$/iu;
const email = /[^\s<>()[\]{},;:"“”@]+@[^\s<>()[\]{},;:"“”@]+/gu;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const selectionNeeded =
  "Chrome 正停留在资料选择器。请根据可核实的信息确定所需的资料，再重新核验选择器。";
const ambiguous = "无法安全确认本机 Chrome 窗口。请询问要使用的窗口或个人资料，再按回答重新核验。";
const opened = "已确认本机 Chrome 窗口打开。登录状态未确认。";
const changed = "等待答复期间 Chrome 资料选择器发生变化，未选择任何资料。请重新请求。";
const pollDelays = [0, 100, 180, 270, 450, 650, 900, 1000];

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function key({ pid, window_id }: Anchor) {
  return `${pid}:${window_id}`;
}

function structure(data: Row): Window[] | undefined {
  if (
    data.status === "refused" ||
    data.refusal ||
    !Array.isArray(data.windows) ||
    data.windows.length > 64
  )
    return;
  const seen = new Set<string>();
  const windows: Window[] = [];
  for (const entry of data.windows) {
    const { pid, window_id, title } = asRow(entry);
    if (!positive(pid) || pid > 0xffffffff || !positive(window_id)) return;
    const anchor = { pid, window_id };
    const id = key(anchor);
    if (seen.has(id)) return;
    seen.add(id);
    windows.push({ anchor, title: text(title) });
  }
  return windows;
}

function role(row: Row) {
  return text(row.role)
    .toLowerCase()
    .replace(/[\s_-]/gu, "");
}

function box(row: Row): Box | undefined {
  const frame = asRow(row.frame);
  const { x, y } = frame;
  const w = frame.w ?? frame.width;
  const h = frame.h ?? frame.height;
  if (
    typeof x === "number" &&
    typeof y === "number" &&
    typeof w === "number" &&
    typeof h === "number" &&
    [x, y, w, h].every(Number.isFinite) &&
    w > 0 &&
    h > 0
  )
    return { x, y, w, h };
}

function aligned(left: Box, right: Box) {
  return left.x + left.w <= right.x && Math.abs(left.y - right.y) < Math.min(left.h, right.h) / 2;
}

function shareable(value: string) {
  const label = value
    .slice(0, 1024)
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!label || /(?:[\w+.-]+:\/\/|www\.)/iu.test(label)) return "";
  const name = label
    .replace(email, "")
    .replace(/\(\s*\)|<\s*>/gu, "")
    .trim();
  return name.includes("@")
    ? ""
    : Array.from(graphemes.segment(name), ({ segment }) => segment)
        .slice(0, 64)
        .join("");
}

function accountHint(labels: string[]) {
  const accounts = new Set(
    labels.flatMap((label) =>
      [...label.slice(0, 1024).normalize("NFKC").matchAll(email)].map(([account]) =>
        account.replace(/\.+$/u, "").toLowerCase(),
      ),
    ),
  );
  if (accounts.size !== 1) return "";
  const [local, domain] = [...accounts][0]!.split("@");
  const localInitial = local?.match(/^[\p{L}\p{N}]/u)?.[0];
  const domainInitial = domain?.match(/^[\p{L}\p{N}]/u)?.[0];
  if (!localInitial || !domainInitial) return "";
  return `（账号 ${localInitial}•••@${domainInitial}•••）`;
}

function readCards(elements: Row[], document?: Row): Card[] {
  const byIndex = new Map<number, Row>();
  for (const element of elements) {
    const index = element.element_index;
    if (
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      byIndex.has(index)
    )
      return [];
    byIndex.set(index, element);
  }
  function ancestors(row: Row) {
    const ids: number[] = [];
    for (let next = row; ids.length < 25;) {
      const parent = next.parent_index ?? next.parent_element_index ?? next.parent;
      if (typeof parent !== "number" || ids.includes(parent) || !byIndex.has(parent)) break;
      ids.push(parent);
      next = byIndex.get(parent)!;
    }
    return ids;
  }
  const documentIndex =
    typeof document?.element_index === "number" ? document.element_index : undefined;
  const scope = document
    ? elements.filter(
        (row) =>
          documentIndex !== undefined &&
          row.in_web_content === true &&
          ancestors(row).includes(documentIndex),
      )
    : elements;
  const buttons = scope.flatMap((row) => {
    const token = text(row.element_token);
    const label = text(row.label);
    const frame = box(row);
    return ["button", "menuitem", "splitbutton"].includes(role(row)) &&
      row.enabled !== false &&
      label &&
      frame &&
      dailyChromeElementToken.test(token)
      ? [{ token, label, frame, path: ancestors(row) }]
      : [];
  });
  const menus = buttons.filter(({ label }) => menuLabel.test(label));
  const choices = buttons.filter(({ label }) => !menuLabel.test(label) && !systemLabel.test(label));
  if (!menus.length || menus.length > 4 || menus.length > choices.length) return [];
  // Chrome can flatten the cards, menus and Add button into siblings. A profile
  // menu must belong to a single card; a button without a menu isn't a profile.
  const profiles = menus.map((menu) => {
    const matches = choices.flatMap((card) => {
      const parent = menu.path.find((id) => card.path.includes(id));
      if (parent === undefined) return [];
      const centerX = menu.frame.x + menu.frame.w / 2;
      const centerY = menu.frame.y + menu.frame.h / 2;
      const inside =
        centerX >= card.frame.x &&
        centerX < card.frame.x + card.frame.w &&
        centerY >= card.frame.y &&
        centerY < card.frame.y + card.frame.h / 2;
      const ownGroup = !choices.some((other) => other !== card && other.path.includes(parent));
      return inside || (!document && ownGroup) ? [{ card, menu, parent }] : [];
    });
    return matches.length === 1 ? matches[0] : undefined;
  });
  if (profiles.some((match) => !match)) return [];
  const pairs = profiles.filter((match) => match !== undefined);
  if (new Set(pairs.map(({ card }) => card)).size !== pairs.length) return [];
  const unpaired = choices.filter((card) => !pairs.some((pair) => pair.card === card));
  if (!document && unpaired.length) return [];
  // An unmatched card with a profile-name field can indicate a missing menu.
  // In that case the remaining cards don't establish the user's requested side.
  const nameFields = scope.flatMap((row) => {
    const frame = box(row);
    return role(row) === "edit" && frame ? [frame] : [];
  });
  if (
    unpaired.some(({ frame }) =>
      nameFields.some(
        (field) =>
          field.x >= frame.x &&
          field.y >= frame.y &&
          field.x + field.w <= frame.x + frame.w &&
          field.y + field.h <= frame.y + frame.h,
      ),
    )
  )
    return [];
  if (
    pairs.some(({ card: { frame: a } }, index) =>
      pairs
        .slice(index + 1)
        .some(
          ({ card: { frame: b } }) =>
            a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h,
        ),
    )
  )
    return [];
  const horizontal =
    pairs.length === 2 &&
    aligned(...(pairs.map(({ card }) => card.frame).sort((a, b) => a.x - b.x) as [Box, Box]));
  const ordered = pairs.sort((a, b) =>
    horizontal
      ? a.card.frame.x - b.card.frame.x
      : a.card.frame.y - b.card.frame.y || a.card.frame.x - b.card.frame.x,
  );
  const cards = ordered.map(({ card, menu, parent }, index): Card => {
    const labels = [card.label, menu.label];
    if (
      parent !== document?.element_index &&
      !choices.some((other) => other !== card && other.path.includes(parent))
    ) {
      for (const row of elements) {
        if (
          ["text", "statictext", "heading"].includes(role(row)) &&
          ancestors(row).includes(parent)
        ) {
          const label = text(row.label);
          if (label) labels.push(label);
        }
      }
    }
    const side = horizontal ? (index === 0 ? "left" : "right") : undefined;
    const position = side === "left" ? "左侧" : side === "right" ? "右侧" : `第 ${index + 1} 项`;
    const name = shareable(card.label) || "Chrome 个人资料";
    return {
      side,
      token: card.token,
      frame: card.frame,
      identity: JSON.stringify([...new Set(labels)].sort()),
      option: `${position} · ${name}${accountHint(labels)}`,
    };
  });
  if (
    new Set(cards.map(({ identity }) => identity)).size !== cards.length ||
    new Set(cards.map(({ token }) => token)).size !== cards.length
  )
    return [];
  return cards;
}

function pickerLayout(cards: Card[]) {
  const left = Math.min(...cards.map(({ frame }) => frame.x));
  const top = Math.min(...cards.map(({ frame }) => frame.y));
  return createHash("sha256")
    .update(
      JSON.stringify(
        cards.map(({ identity, side, option, frame: { x, y, w, h } }) => [
          identity,
          side,
          option,
          x - left,
          y - top,
          w,
          h,
        ]),
      ),
    )
    .digest("hex");
}

function possiblePicker({ title }: Window) {
  return pickerTitle.test(title) || genericChromeTitle.test(title);
}

function nativeWindowElements(anchor: Anchor, data: Row): Row[] | undefined {
  if (
    data.status === "refused" ||
    data.refusal ||
    data.degraded === true ||
    data.truncated === true ||
    data.elements_complete === false ||
    data.pid !== anchor.pid ||
    data.window_id !== anchor.window_id ||
    !Array.isArray(data.elements) ||
    data.elements.length > dailyChromeSnapshot.max_elements
  )
    return;
  return data.elements.map(asRow);
}

// The Windows driver omits the flag on native controls, and some earlier replies send false.
function isNativeElement(element: Row) {
  return element.in_web_content === false || !Object.hasOwn(element, "in_web_content");
}

function hasPickerDocument(elements: Row[]) {
  return elements.some(
    (row) =>
      row.in_web_content !== true && role(row) === "document" && pickerTitle.test(text(row.label)),
  );
}

/** A verified ordinary Chrome window has exactly one native address bar. */
export function dailyChromeAddressBar({ anchor, title }: Window, data: Row): Row | undefined {
  const elements = nativeWindowElements(anchor, data);
  const caption = text(data.window_title);
  if (
    !elements ||
    [title, caption].some((label) => privateLabel.test(label) || pickerTitle.test(label)) ||
    (genericChromeTitle.test(title) && hasPickerDocument(elements))
  )
    return;
  const native = elements.filter(isNativeElement);
  if (native.some((row) => privateLabel.test(text(row.label)))) return;
  const bars = native.filter(
    (row) => ["edit", "combobox"].includes(role(row)) && addressLabel.test(text(row.label)),
  );
  if (bars.length === 1) return bars[0];
}

/** Only an already exposed native profile menu supplies account state; never open it to infer a state. */
export function dailyChromeProfileSignIn(anchor: Anchor, data: Row): ChromeProfileSignIn {
  const elements = nativeWindowElements(anchor, data);
  if (!elements) return "unknown";
  let menuCount = 0;
  let lastIndex = -1;
  const parents: { depth: number; menu: boolean; excluded: boolean }[] = [];
  const states = new Set<ChromeProfileSignIn>();
  // The Windows driver emits structured elements in depth-first snapshot order.
  // Named controls in another profile's group do not describe the active profile.
  for (const element of elements) {
    const { depth, element_index: index } = element;
    if (
      !Number.isSafeInteger(depth) ||
      typeof depth !== "number" ||
      depth < 0 ||
      !Number.isSafeInteger(index) ||
      typeof index !== "number" ||
      index <= lastIndex
    )
      return "unknown";
    lastIndex = index;
    while (parents.at(-1) && parents.at(-1)!.depth >= depth) parents.pop();
    const kind = role(element);
    const label = text(element.label);
    const parent = parents.at(-1);
    const excluded =
      Boolean(parent?.excluded) ||
      !isNativeElement(element) ||
      kind === "document" ||
      ((kind === "group" || kind === "list") && otherProfiles.test(label));
    const menu = !excluded && kind === "menu" && accountMenu.test(label);
    if (menu) menuCount++;
    if (
      !excluded &&
      parent?.menu &&
      element.enabled === true &&
      (kind === "button" || kind === "menuitem")
    ) {
      if (accountSignedIn.test(label)) states.add("signed_in");
      else if (accountSignedOut.test(label)) states.add("signed_out");
    }
    parents.push({ depth, menu: menu || Boolean(parent?.menu), excluded });
  }
  return menuCount === 1 && states.size === 1 ? states.values().next().value! : "unknown";
}

function inspectWindow(window: Window, data: Row): WindowState {
  const { anchor } = window;
  const elements = nativeWindowElements(anchor, data);
  if (!elements) return { kind: "pending" };
  if (dailyChromeAddressBar(window, data)) return { kind: "regular", anchor };
  const native = elements.filter((row) => row.in_web_content !== true);
  const pickerCaption =
    pickerTitle.test(window.title) &&
    (!text(data.window_title) || pickerTitle.test(text(data.window_title)));
  const documents = native.filter(
    (row) => role(row) === "document" && pickerTitle.test(text(row.label)),
  );
  const genericCaption =
    genericChromeTitle.test(window.title) && genericChromeTitle.test(text(data.window_title));
  // Conflicting address-bar and picker evidence never produces a navigable window or a click.
  if (
    (pickerCaption || (genericCaption && documents.length)) &&
    native.some(
      (row) => ["edit", "combobox"].includes(role(row)) && addressLabel.test(text(row.label)),
    )
  )
    return { kind: "ambiguous" };
  const document = documents.length === 1 ? documents[0] : undefined;
  const namedPrompt =
    pickerCaption &&
    elements.some(
      (row) =>
        ["heading", "text", "statictext"].includes(role(row)) && pickerTitle.test(text(row.label)),
    );
  if ((!pickerCaption && !genericCaption) || (!document && !namedPrompt))
    return { kind: "pending" };
  if (data.elements_complete !== true || data.truncated === true) return { kind: "pending" };
  const cards = readCards(elements, document);
  return cards.length
    ? {
        kind: "picker",
        anchor,
        cards,
        revision: positive(data.ui_tree_revision) ? data.ui_tree_revision : undefined,
      }
    : { kind: "pending" };
}

export function dailyChromeActionRefused(result: Row) {
  return (
    result.ok === false ||
    result.success === false ||
    ["refused", "failed", "error"].includes(text(result.status)) ||
    !!result.refusal ||
    result.effect === "refused" ||
    result.committed === "not_committed"
  );
}

/** Launches system Chrome or operates its profile selector. It does not connect to a tab. */
export async function launchDailyChrome(
  client: DailyChromeClient,
  signal: AbortSignal,
  guard: () => void,
  onDispatch: (recovery?: ChromeLaunchRecovery) => void,
  selection?: DailyChromePickerSelection,
  retry?: Extract<ChromeLaunchRecovery, { kind: "picker" }>,
  configuredProfile?: DailyChromeProfileSelection,
  revalidateProfile?: () => Promise<void>,
): Promise<ChromeLaunchResult> {
  const unconfirmed = (
    message: string,
    recovery: ChromeLaunchRecovery = retry ?? { kind: "picker" },
  ): Extract<ChromeLaunchResult, { status: "unconfirmed" }> => ({
    status: "unconfirmed",
    message,
    recovery,
  });
  const check = () => {
    signal.throwIfAborted();
    guard();
  };
  async function dailyWindows() {
    check();
    const windows = structure(await client.call("list_windows", dailyChromeList));
    check();
    if (!windows) return;
    const pids = [...new Set(windows.map(({ anchor }) => anchor.pid))];
    const kinds = await classifyChromeProcesses(pids, signal);
    check();
    if (pids.some((pid) => !kinds.has(pid) || kinds.get(pid) === "unknown")) return;
    return windows.filter(({ anchor }) => kinds.get(anchor.pid) === "daily");
  }
  async function observe(window: Window): Promise<WindowState> {
    check();
    const state = await client.call("get_window_state", {
      ...window.anchor,
      ...dailyChromeSnapshot,
    });
    check();
    return inspectWindow(window, state);
  }
  async function observeCandidates(windows: Window[], onlyPicker = false): Promise<WindowState> {
    const candidates = windows.filter(possiblePicker);
    if (
      candidates.length > 4 ||
      candidates.filter(({ title }) => pickerTitle.test(title)).length > 1
    )
      return { kind: "ambiguous" };
    let picker: ProfilePicker | undefined;
    let regular: WindowState | undefined;
    let pending = false;
    for (const window of candidates) {
      const state = await observe(window);
      if (state.kind === "ambiguous") return state;
      if (state.kind === "pending") pending = true;
      if (state.kind === "regular") regular = state;
      if (state.kind === "picker") {
        if (picker) return { kind: "ambiguous" };
        picker = state;
      }
    }
    if (pending) return { kind: "pending" };
    if (picker) return picker;
    if (onlyPicker) return { kind: "pending" };
    if (windows.length !== 1) return { kind: "multiple_windows" };
    return regular ?? (await observe(windows[0]!));
  }
  async function awaitWindow(
    first?: Window[],
    afterChoice?: { picker: Anchor; previous: Set<string> },
  ): Promise<WindowState> {
    for (const pause of pollDelays) {
      if (pause) await delay(pause, undefined, { signal });
      const windows = (first ?? (await dailyWindows()))?.filter(
        ({ anchor }) => !afterChoice?.previous.has(key(anchor)),
      );
      first = undefined;
      if (!windows?.length) continue;
      if (!afterChoice) {
        // A retry observes the existing selector; it cannot launch or take over an ordinary window.
        const state = await observeCandidates(windows, Boolean(retry));
        if (retry?.window && state.kind === "picker" && key(state.anchor) !== key(retry.window))
          return { kind: "ambiguous" };
        if (state.kind !== "pending") return state;
        continue;
      }
      const picker = windows.find(({ anchor }) => key(anchor) === key(afterChoice.picker));
      const openedWindows = windows.filter((window) => window !== picker);
      if (openedWindows.length > 1) return { kind: "ambiguous" };
      if (picker) {
        const current = await observe(picker);
        if (current.kind === "regular" && !openedWindows.length) return current;
        if (current.kind === "ambiguous" || (current.kind === "regular" && openedWindows.length))
          return { kind: "ambiguous" };
        // While the selector still exists, a second window does not confirm its choice.
        continue;
      }
      const candidate = openedWindows[0]!;
      if (candidate.anchor.pid !== afterChoice.picker.pid) return { kind: "ambiguous" };
      const current = await observe(candidate);
      if (current.kind === "regular" || current.kind === "ambiguous") return current;
    }
    return { kind: "pending" };
  }
  if (
    typeof selection === "number" &&
    (!Number.isInteger(selection) ||
      selection < 1 ||
      selection > 4 ||
      !retry?.window ||
      !retry.layout)
  )
    return unconfirmed(selectionNeeded);
  const before = await dailyWindows();
  if (!before) return unconfirmed(ambiguous);
  if (retry && !before.length) return unconfirmed(selectionNeeded);
  if (configuredProfile && selection === undefined && !retry) {
    const selected = await resolveDailyChromeProfile(configuredProfile);
    check();
    const recovery = { kind: "verify_profile_launch" } as const;
    if (!selected)
      return {
        status: "unconfirmed",
        message: "没有找到设置中的本机 Chrome 资料。请核对浏览器设置。",
      };
    const uncertain = () =>
      unconfirmed(
        "已尝试打开设定的 Chrome 资料，但未确认新窗口。请观察现有窗口；不要重启或改用其他资料。",
        recovery,
      );
    const marker = randomUUID();
    const title = dailyChromeLaunchTitle(marker);
    const markerTitles = new Set([title, `${title} - Google Chrome`]);
    const previous = new Set(before.map(({ anchor }) => key(anchor)));
    let dispatched = false;
    try {
      const launched = await openDailyChromeProfileWindow(
        selected.id,
        marker,
        signal,
        check,
        () => {
          dispatched = true;
          onDispatch(recovery);
        },
        revalidateProfile,
      );
      check();
      if (!launched)
        return dispatched
          ? uncertain()
          : { status: "unconfirmed", message: "设定的本机 Chrome 资料在启动前已不可用。" };
      for (const pause of pollDelays) {
        if (pause) await delay(pause, undefined, { signal });
        const windows = (await dailyWindows())?.filter(({ anchor }) => !previous.has(key(anchor)));
        const matches: Anchor[] = [];
        for (const window of (windows ?? []).slice(0, 5)) {
          if (!markerTitles.has(window.title)) continue;
          const state = await client.call("get_window_state", {
            ...window.anchor,
            ...dailyChromeSnapshot,
          });
          check();
          if (markerTitles.has(text(state.window_title)) && dailyChromeAddressBar(window, state))
            matches.push(window.anchor);
        }
        if (matches.length > 1) break;
        if (matches.length === 1)
          return {
            status: "confirmed",
            window: matches[0]!,
            message: "已确认本机 Chrome 新窗口打开；账号及网站登录状态未确认。",
          };
      }
      return uncertain();
    } catch (error) {
      check();
      if (!dispatched) throw error;
      return uncertain();
    }
  }
  if (!before.length) {
    const launched = await client.call("launch_app", {}, () => onDispatch());
    check();
    if (dailyChromeActionRefused(launched))
      return unconfirmed(
        "Chrome 未确认启动。请询问用户是否有要使用的现有窗口，再重新核验。",
        selection !== undefined ? { kind: "picker" } : { kind: "choose_window" },
      );
  }
  const found = await awaitWindow(before.length ? before : undefined);
  if (found.kind === "regular") {
    if (selection !== undefined)
      return unconfirmed(
        "当前 Chrome 未显示资料选择器。请确认所需资料，并在选择器可见后重新核验。",
      );
    return {
      status: "confirmed",
      window: found.anchor,
      message: before.length ? "已有本机 Chrome 窗口。登录状态未确认。" : opened,
    };
  }
  if (found.kind === "multiple_windows" && selection === undefined)
    return unconfirmed(ambiguous, { kind: "choose_window" });
  if (found.kind !== "picker") return unconfirmed(ambiguous);
  const layout = pickerLayout(found.cards);
  const pickerRecovery = { kind: "picker", window: found.anchor, layout } as const;
  if (selection !== undefined && retry?.layout !== undefined && retry.layout !== layout)
    return unconfirmed(changed, retry);
  const index =
    typeof selection === "number"
      ? selection - 1
      : found.cards.findIndex(({ side }) => side && side === selection);
  if (index < 0 || index >= found.cards.length)
    return {
      ...unconfirmed(selectionNeeded, pickerRecovery),
      picker: {
        ...found.anchor,
        candidates: found.cards.map(({ option, side }, i) => ({
          index: i + 1,
          label: option,
          ...(side ? { side } : {}),
        })),
      },
    };
  const windows = await dailyWindows();
  if (!windows || !windows.some(({ anchor }) => key(anchor) === key(found.anchor)))
    return unconfirmed(changed, pickerRecovery);
  const fresh = await observeCandidates(windows, true);
  if (
    fresh.kind !== "picker" ||
    key(fresh.anchor) !== key(found.anchor) ||
    pickerLayout(fresh.cards) !== layout
  )
    return unconfirmed(changed, pickerRecovery);
  check();
  const selectionRecovery = { kind: "verify_selection", window: fresh.anchor } as const;
  const uncertain = () =>
    unconfirmed(
      "已尝试选择 Chrome 个人资料，但无法确认窗口。请重新核验原窗口，不要重复选择。",
      selectionRecovery,
    );
  let dispatched = false;
  try {
    const clicked = await client.call(
      "click",
      {
        ...fresh.anchor,
        element_token: fresh.cards[index]!.token,
        ...(fresh.revision === undefined ? {} : { ui_tree_revision: fresh.revision }),
        delivery_mode: "background",
      },
      () => {
        dispatched = true;
        onDispatch(selectionRecovery);
      },
    );
    check();
    if (dailyChromeActionRefused(clicked)) return uncertain();
    const previous = new Set(
      windows.map(({ anchor }) => key(anchor)).filter((id) => id !== key(fresh.anchor)),
    );
    const ready = await awaitWindow(undefined, { picker: fresh.anchor, previous });
    return ready.kind === "regular"
      ? { status: "confirmed", window: ready.anchor, message: opened }
      : uncertain();
  } catch (error) {
    check();
    if (!dispatched) throw error;
    return uncertain();
  }
}
