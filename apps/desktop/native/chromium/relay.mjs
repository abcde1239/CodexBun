import { createConnection } from "node:net";
import { desktopStatusHello, desktopStatusPipeName, maxMessageBytes, pipeName } from "./bridge.mjs";
import { listenWindowsPipe } from "./windows-pipe.mjs";

const targetedEffects = new Set([
  "click",
  "fill",
  "press_key",
  "hover",
  "select_option",
  "choose_file",
]);
function validOpenUrl(value) {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^https?:\/\/[^/\\]/.test(value) ||
    /[\s\\\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.href === value;
  } catch {
    return false;
  }
}

const visualEffects = new Set(["click_at_xy", "drag", "move_path"]);
const effects = new Set([...targetedEffects, ...visualEffects, "scroll", "open_url"]);
const isPoint = (point) =>
  point &&
  Number.isInteger(point.x) &&
  point.x >= 0 &&
  point.x < 8192 &&
  Number.isInteger(point.y) &&
  point.y >= 0 &&
  point.y < 8192;
const boundFields = ["id", "op", "shareId", "tabId", "documentId", "generation", "url"];
const allowKeys = (request, fields) => Object.keys(request).every((key) => fields.includes(key));
const commands = new Set([
  "identity",
  "read",
  "controls",
  "list_tabs",
  "group_status",
  "revoke",
  "wait_for_element",
  "diagnostics",
  "inspect_styles",
  "capture_screenshot",
  ...effects,
]);
const waitSelectorPattern =
  /^(?:[a-z][\w-]*)?(?:[.#][a-z_][\w-]*)+(?:(?: +| *> *)(?:[a-z][\w-]*)?(?:[.#][a-z_][\w-]*)+)*$/i;
const shareIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const keys = new Set([
  "Enter",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Backspace",
  "Delete",
  "Tab",
]);
const errors = new Set([
  "not_shared",
  "stale_share",
  "tab_unavailable",
  "unsupported",
  "invalid_selector",
  "control_not_found",
  "ambiguous_control",
  "control_not_actionable",
  "busy",
  "paused",
  "capture_not_allowed",
  "file_picker_requires_user",
  "operation_uncertain",
  "debugger_unavailable",
  "viewport_changed",
]);
export async function runRelay(address = pipeName(), statusAddress = desktopStatusPipeName()) {
  let stopPipe;
  let desktop;
  let handshake;
  let inflight;
  let started = false;
  let stopped = false;

  function exit(code = 0) {
    if (stopped) return;
    stopped = true;
    clearTimeout(inflight?.timer);
    clearTimeout(handshake);
    desktop?.destroy();
    stopPipe?.();
    process.exit(code);
  }

  function nativeSend(message, afterWrite) {
    const body = Buffer.from(JSON.stringify(message));
    if (body.length > maxMessageBytes) throw new Error("Native message too large");
    const frame = Buffer.allocUnsafe(4 + body.length);
    frame.writeUInt32LE(body.length);
    body.copy(frame, 4);
    process.stdout.write(frame, afterWrite);
  }

  function pipeReply(respond, message, afterWrite) {
    let line = `${JSON.stringify(message)}\n`;
    if (Buffer.byteLength(line) > maxMessageBytes + 1) {
      line = `${JSON.stringify({ id: message.id, ok: false, error: "unsupported" })}\n`;
    }
    respond(line, afterWrite);
  }

  function fromDesktop(line, respond) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      // Malformed pipe input cannot reach Chrome.
    }
    const id = request?.id;
    const op = request?.op;
    if (typeof id !== "string" || !id || id.length > 128) {
      pipeReply(respond, { id: "", ok: false, error: "unsupported" });
      return;
    }
    const boundIdentity =
      op === "identity" && (Object.hasOwn(request, "shareId") || Object.hasOwn(request, "tabId"));
    const groupRequest = op === "list_tabs" || op === "group_status";
    if (
      !commands.has(op) ||
      ((boundIdentity || groupRequest) &&
        (typeof request.shareId !== "string" || !shareIdPattern.test(request.shareId))) ||
      (boundIdentity && (!Number.isSafeInteger(request.tabId) || request.tabId < 0)) ||
      (op !== "identity" && (typeof request.shareId !== "string" || request.shareId.length > 64))
    ) {
      pipeReply(respond, { id, ok: false, error: "unsupported" });
      return;
    }
    if (
      op !== "identity" &&
      op !== "revoke" &&
      !groupRequest &&
      (!Number.isSafeInteger(request.tabId) ||
        request.tabId < 0 ||
        typeof request.documentId !== "string" ||
        !/^[a-z0-9-]{1,128}$/i.test(request.documentId) ||
        typeof request.url !== "string" ||
        request.url.length > 4096 ||
        !Number.isSafeInteger(request.generation) ||
        request.generation < 0 ||
        !(request.url.startsWith("https://") || request.url.startsWith("http://")))
    ) {
      pipeReply(respond, { id, ok: false, error: "stale_share" });
      return;
    }
    if (
      (targetedEffects.has(op) || op === "inspect_styles" || op === "wait_for_element") &&
      (typeof request.selector !== "string" ||
        !request.selector.trim() ||
        request.selector.length > 256 ||
        (op === "wait_for_element" && !waitSelectorPattern.test(request.selector)))
    ) {
      pipeReply(respond, { id, ok: false, error: "invalid_selector" });
      return;
    }
    if (
      (targetedEffects.has(op) || op === "inspect_styles") &&
      (typeof request.expectedLabel !== "string" ||
        request.expectedLabel.length > 128 ||
        !["button", "link", "textbox", "combobox", "file"].includes(request.expectedRole) ||
        (op === "click" && !["button", "link"].includes(request.expectedRole)) ||
        ((op === "fill" || op === "press_key") && request.expectedRole !== "textbox") ||
        (op === "select_option" && request.expectedRole !== "combobox") ||
        (op === "choose_file" && request.expectedRole !== "file"))
    ) {
      pipeReply(respond, { id, ok: false, error: "control_not_actionable" });
      return;
    }
    if (
      (op === "fill" &&
        (typeof request.text !== "string" ||
          request.text.length > 1000 ||
          /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(request.text))) ||
      (op === "select_option" &&
        (typeof request.text !== "string" ||
          !request.text ||
          request.text.trim() !== request.text ||
          request.text.length > 128 ||
          /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(request.text))) ||
      (op === "scroll" && request.text !== "up" && request.text !== "down") ||
      (op === "press_key" && !keys.has(request.key))
    ) {
      pipeReply(respond, { id, ok: false, error: "unsupported" });
      return;
    }
    if (
      op === "controls" &&
      Object.hasOwn(request, "controlOffset") &&
      (!Number.isSafeInteger(request.controlOffset) || request.controlOffset < 0)
    ) {
      pipeReply(respond, { id, ok: false, error: "unsupported" });
      return;
    }
    if (
      (op === "inspect_styles" &&
        !allowKeys(request, [...boundFields, "selector", "expectedLabel", "expectedRole"])) ||
      (visualEffects.has(op) &&
        (typeof request.viewportId !== "string" ||
          !/^[a-f0-9]{32}$/.test(request.viewportId) ||
          (op === "click_at_xy" &&
            (!allowKeys(request, [...boundFields, "viewportId", "x", "y"]) || !isPoint(request))) ||
          (op !== "click_at_xy" &&
            (!allowKeys(request, [...boundFields, "viewportId", "path"]) ||
              !Array.isArray(request.path) ||
              request.path.length < (op === "move_path" ? 1 : 2) ||
              request.path.length > 24 ||
              !request.path.every((point) => isPoint(point) && allowKeys(point, ["x", "y"]))))))
    ) {
      pipeReply(respond, { id, ok: false, error: "unsupported" });
      return;
    }
    if (op === "open_url" && !validOpenUrl(request.targetUrl)) {
      pipeReply(respond, { id, ok: false, error: "unsupported" });
      return;
    }
    if (inflight) {
      pipeReply(respond, { id, ok: false, error: "busy" });
      return;
    }
    const timer = setTimeout(() => {
      inflight = undefined;
      pipeReply(
        respond,
        { id, ok: false, error: effects.has(op) ? "operation_uncertain" : "not_shared" },
        exit,
      );
    }, 4000);
    inflight = { id, op, timer, respond };
    nativeSend({
      type: "command",
      id,
      op,
      ...(op !== "identity" || boundIdentity ? { shareId: request.shareId } : {}),
      ...(boundIdentity ? { tabId: request.tabId } : {}),
      ...(op !== "identity" && op !== "revoke" && !groupRequest
        ? {
            tabId: request.tabId,
            documentId: request.documentId,
            generation: request.generation,
            url: request.url,
          }
        : {}),
      ...(["fill", "select_option", "scroll"].includes(op) ? { text: request.text } : {}),
      ...(op === "press_key" ? { key: request.key } : {}),
      ...(op === "open_url" ? { targetUrl: request.targetUrl } : {}),
      ...(op === "click_at_xy"
        ? { viewportId: request.viewportId, x: request.x, y: request.y }
        : {}),
      ...(op === "drag" || op === "move_path"
        ? { viewportId: request.viewportId, path: request.path }
        : {}),
      ...(op === "controls" && Object.hasOwn(request, "controlOffset")
        ? { controlOffset: request.controlOffset }
        : {}),
      ...(targetedEffects.has(op) || op === "inspect_styles" || op === "wait_for_element"
        ? { selector: request.selector }
        : {}),
      ...(targetedEffects.has(op) || op === "inspect_styles"
        ? {
            expectedLabel: request.expectedLabel,
            expectedRole: request.expectedRole,
          }
        : {}),
    });
  }

  function fromExtension(message) {
    if (!started && (message?.type === "observe" || message?.type === "open")) {
      started = true;
      const share = message.type === "open";
      const socket = createConnection(statusAddress);
      desktop = socket;
      let hello = "";
      let ready = false;
      let offline = false;
      handshake = setTimeout(() => exit(1), 2500);
      socket.once("error", (error) => {
        if (!share && !ready && error.code === "ENOENT") {
          offline = true;
          clearTimeout(handshake);
          nativeSend({ type: "offline" }, () => exit(0));
          return;
        }
        exit(ready ? 0 : 1);
      });
      socket.once("close", () => {
        if (!offline) exit(ready ? 0 : 1);
      });
      socket.on("data", (chunk) => {
        // Bound the first packet and reject unexpected or incompatible endpoints.
        if (ready || chunk.length > desktopStatusHello.length - hello.length) return exit(1);
        hello += chunk.toString("ascii");
        if (!desktopStatusHello.startsWith(hello)) return exit(1);
        if (hello !== desktopStatusHello) return;
        clearTimeout(handshake);
        try {
          if (share) stopPipe = listenWindowsPipe(address, fromDesktop, () => exit());
          ready = true;
          nativeSend({ type: share ? "ready" : "online" });
        } catch {
          exit(1);
        }
      });
      return;
    }
    if (message?.type !== "result" || !inflight || message.id !== inflight.id) return;
    const { id, op, timer, respond } = inflight;
    clearTimeout(timer);
    inflight = undefined;
    if (op === "group_status" && message.ok === true) {
      pipeReply(
        respond,
        message.value?.active === true
          ? { id, ok: true, value: { active: true } }
          : { id, ok: false, error: "unsupported" },
      );
    } else if (message.ok === true && message.value && typeof message.value === "object") {
      pipeReply(
        respond,
        { id, ok: true, value: message.value },
        op === "revoke" ? exit : undefined,
      );
    } else {
      pipeReply(respond, {
        id,
        ok: false,
        error: errors.has(message.error) ? message.error : "unsupported",
        ...(op === "identity" &&
          message.error === "paused" &&
          typeof message.shareId === "string" &&
          shareIdPattern.test(message.shareId) && {
            shareId: message.shareId,
          }),
      });
    }
  }

  try {
    let pending = Buffer.alloc(0);
    for await (const data of process.stdin) {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 4) {
        const length = pending.readUInt32LE();
        if (!length || length > maxMessageBytes)
          throw new Error("Invalid Chrome native message length");
        if (pending.length < length + 4) break;
        fromExtension(JSON.parse(pending.toString("utf8", 4, length + 4)));
        pending = pending.subarray(length + 4);
      }
    }
    exit();
  } catch (error) {
    // Chrome captures stderr for troubleshooting; never print requests or page data.
    process.stderr.write(
      `CodexBun Chrome native host unavailable: ${error?.code ?? error?.name ?? "Error"}\n`,
    );
    exit(1);
  }
}

if (import.meta.main) await runRelay();
