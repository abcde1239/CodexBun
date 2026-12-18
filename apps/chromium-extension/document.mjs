// This function is injected by chrome.scripting into the top-level isolated world.
// It is deliberately self-contained: nothing from the calling context gets serialized.
export function sharedDocument(
  operation,
  expectedUrl,
  selector,
  expectedLabel,
  expectedRole,
  text,
  key,
  controlOffset,
) {
  const url = location.href;
  const identity = () => ({ url, title: document.title.slice(0, 512) });
  const fail = (error) => ({ ok: false, error });
  const result = (value) => ({ ok: true, value });
  const usageSlot = Symbol.for("codexbun.shared-tab.usage");
  const removeUsage = () => {
    const previous = globalThis[usageSlot];
    previous?.host.remove();
    clearTimeout(previous?.timer);
    delete globalThis[usageSlot];
  };
  if (operation === "usage") {
    // This namespace belongs to the extension's isolated world. The closed shadow keeps
    // the notice text out of page text and accessibility queries; it cannot receive input.
    if (globalThis[usageSlot]?.owner === expectedRole || selector) removeUsage();
    if (!selector?.text || !document.documentElement || document.prerendering) return result(null);
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.inert = true;
    host.style.cssText =
      "all:initial!important;position:fixed!important;inset:auto 12px 12px auto!important;" +
      "max-width:calc(100vw - 24px)!important;z-index:2147483647!important;" +
      "pointer-events:none!important;display:block!important;color-scheme:light dark!important";
    const shadow = host.attachShadow({ mode: "closed" });
    const text = document.createElement("span");
    text.style.cssText =
      "display:block;box-sizing:border-box;max-width:100%;overflow-wrap:anywhere;" +
      "font:500 12px/1.4 system-ui,sans-serif;padding:6px 10px;border:1px solid ButtonBorder;" +
      "border-radius:8px;color:CanvasText;background:Canvas;pointer-events:none";
    text.dir = "auto";
    text.textContent = selector.text;
    shadow.append(text);
    document.documentElement.append(host);
    const remove = () => {
      host.remove();
      if (globalThis[usageSlot]?.host === host) delete globalThis[usageSlot];
    };
    const timer = setTimeout(remove, 2_500);
    globalThis[usageSlot] = { owner: expectedRole, host, timer };
    return result(null);
  }
  const parsed = new URL(url);
  if (
    document.prerendering ||
    !/^https?:\/\//.test(url) ||
    url.length > 4096 ||
    parsed.username ||
    parsed.password
  ) {
    return fail("unsupported");
  }
  if (expectedUrl !== null && url !== expectedUrl) return fail("stale_share");
  if (operation === "identity") return result(identity());
  if (operation === "debug_viewport") {
    const view = window.visualViewport;
    return result({
      width: window.innerWidth,
      height: window.innerHeight,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      ratio: window.devicePixelRatio,
      visualWidth: view?.width ?? window.innerWidth,
      visualHeight: view?.height ?? window.innerHeight,
      offsetX: view?.offsetLeft ?? 0,
      offsetY: view?.offsetTop ?? 0,
      scale: view?.scale ?? 1,
    });
  }
  // Clear synchronously before page queries or actions even if the worker cleanup was interrupted.
  if (globalThis[usageSlot]) removeUsage();
  if (operation === "diagnostics") {
    const entries = performance.getEntriesByType("resource").slice(0, 250);
    const statusCounts = {
      success: 0,
      redirect: 0,
      clientError: 0,
      serverError: 0,
      unavailable: 0,
    };
    let total = 0;
    let max = 0;
    for (const entry of entries) {
      const elapsed = Number.isFinite(entry.duration) ? Math.max(0, entry.duration) : 0;
      total += elapsed;
      max = Math.max(max, elapsed);
      const status = entry.responseStatus;
      if (status >= 200 && status < 300) statusCounts.success++;
      else if (status >= 300 && status < 400) statusCounts.redirect++;
      else if (status >= 400 && status < 500) statusCounts.clientError++;
      else if (status >= 500 && status < 600) statusCounts.serverError++;
      else statusCounts.unavailable++;
    }
    // Sample browser-generated events only during this request. A share must never leave
    // persistent listeners behind. The isolated world does not have the console log stream.
    const observedErrors = { windowErrors: 0, resourceErrors: 0, unhandledRejections: 0 };
    const bump = (key) => {
      if (observedErrors[key] < 10_000) observedErrors[key]++;
    };
    function onError(event) {
      if (!event.isTrusted) return;
      if (event.target === window && event instanceof ErrorEvent) bump("windowErrors");
      else if (event.target instanceof Element) bump("resourceErrors");
    }
    function onRejection(event) {
      if (event.isTrusted) bump("unhandledRejections");
    }
    return new Promise((resolve) => {
      window.addEventListener("error", onError, true);
      window.addEventListener("unhandledrejection", onRejection);
      setTimeout(() => {
        window.removeEventListener("error", onError, true);
        window.removeEventListener("unhandledrejection", onRejection);
        if (location.href !== url) {
          resolve(fail("stale_share"));
          return;
        }
        resolve(
          result({
            resourceCount: entries.length,
            durationMs: { total: Math.round(total), max: Math.round(max) },
            statusCounts,
            observedErrors,
          }),
        );
      }, 200);
    });
  }
  if (operation === "scroll") {
    if (text !== "up" && text !== "down") return fail("unsupported");
    window.scrollBy({ top: (text === "up" ? -1 : 1) * window.innerHeight, behavior: "instant" });
    return result({ dispatched: true });
  }

  const privateElements =
    "form,input,textarea,select,option,[contenteditable],[role=textbox],[role=combobox],[role=spinbutton],[role=searchbox]";
  const privateText = `${privateElements},script,style,noscript,template,svg,canvas,iframe,object,embed`;
  const visible = (element) => {
    if (!element || element.closest("[hidden],[inert],[aria-hidden=true]")) return false;
    if (typeof element.checkVisibility === "function") {
      return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (
        style.display === "none" ||
        style.contentVisibility === "hidden" ||
        style.opacity === "0"
      ) {
        return false;
      }
    }
    return getComputedStyle(element).visibility === "visible";
  };
  const textFrom = (root, limit, limitNodes) => {
    if (!root) return { text: "", truncated: false };
    let text = "";
    let visited = 0;
    let remaining = 80000;
    const bounded = Symbol();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (++visited > limitNodes) throw bounded;
        if (node.nodeType === Node.ELEMENT_NODE) {
          // Skip containers that have no box of their own but can contain visible text.
          const style = getComputedStyle(node);
          const mask = style.getPropertyValue("-webkit-text-security");
          if (
            node.matches(`${privateText},[hidden],[inert],[aria-hidden=true]`) ||
            style.display === "none" ||
            style.contentVisibility === "hidden" ||
            style.opacity === "0" ||
            (mask && mask !== "none")
          ) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const range = document.createRange();
    try {
      for (let node; (node = walker.nextNode());) {
        if (node.nodeType !== Node.TEXT_NODE || !visible(node.parentElement)) continue;
        const mask = getComputedStyle(node.parentElement).getPropertyValue("-webkit-text-security");
        if (mask && mask !== "none") continue;
        const length = Math.min(node.length, remaining);
        const part = node.substringData(0, length).replace(/\s+/g, " ").trim();
        remaining -= length;
        if (part !== "") {
          range.setStart(node, 0);
          range.setEnd(node, length);
          if ([...range.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0)) {
            const separator = text ? " " : "";
            if (text.length + separator.length + part.length > limit) {
              text += (separator + part).slice(0, limit - text.length);
              throw bounded;
            }
            text += separator + part;
          }
        }
        if (length < node.length) throw bounded;
      }
    } catch (error) {
      if (error !== bounded) throw error;
      return { text: text.replace(/[\uD800-\uDBFF]$/, ""), truncated: true };
    }
    return { text, truncated: false };
  };
  if (operation === "read") return result(textFrom(document.body, 8192, 10000));

  const controlQuery = "a[href],button,summary,[role=button],[role=link],input,textarea,select";
  const sensitive = (node) => {
    const details = ["id", "name", "autocomplete", "aria-label", "placeholder", "inputmode"]
      .map((name) => node.getAttribute(name) || "")
      .concat([...(node.labels || [])].slice(0, 5).map((label) => textFrom(label, 128, 80).text))
      .join(" ");
    return /password|passcode|passphrase|passwd|secret|pin\b|otp\b|one.time|verification|security.code|token|auth|cc-|credit.card|card.number|cvv|cvc|iban|social.security|ssn|bank.account|e.?mail|phone|address|username|密码|口令|验证码|密钥|银行卡|信用卡|身份证|邮箱|手机|地址/i.test(
      details,
    );
  };
  const textbox = (node) => {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) return false;
    if (node instanceof HTMLInputElement && !["text", "search"].includes(node.type)) return false;
    if (
      node.readOnly ||
      node.closest('[contenteditable],[aria-readonly="true"]') ||
      sensitive(node)
    )
      return false;
    const mask = getComputedStyle(node).getPropertyValue("-webkit-text-security");
    return !mask || mask === "none";
  };
  const selectControl = (node) =>
    node instanceof HTMLSelectElement && !node.multiple && node.size <= 1 && !sensitive(node);
  const fileControl = (node) =>
    node instanceof HTMLInputElement && node.type === "file" && !sensitive(node);
  const formSafety = new WeakMap();
  const safeForm = (form) => {
    if (!form) return false;
    if (formSafety.has(form)) return formSafety.get(form);
    const safe = inspectForm(form);
    formSafety.set(form, safe);
    return safe;
  };
  const inspectForm = (form) => {
    if (
      form.method.toLowerCase() !== "get" ||
      form.target ||
      document.querySelector("base[target]")
    )
      return false;
    const destination = new URL(form.action, url);
    if (destination.origin !== location.origin || destination.username || destination.password)
      return false;
    let fields = 0;
    for (const field of form.elements) {
      if (field.matches(":disabled")) continue;
      // Check every submitter before skipping unnamed controls. Overrides can change the
      // destination or method without contributing a named value.
      if (
        field instanceof HTMLButtonElement ||
        (field instanceof HTMLInputElement && ["submit", "image"].includes(field.type))
      ) {
        if (
          field.hasAttribute("formaction") ||
          field.hasAttribute("formmethod") ||
          field.hasAttribute("formtarget") ||
          field.hasAttribute("formenctype") ||
          sensitive(field)
        )
          return false;
        // Image submitters add coordinates even without a name.
        if (field instanceof HTMLInputElement && field.type === "image") return false;
        continue;
      }
      if (field instanceof HTMLFieldSetElement) continue;
      if (
        !(
          field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement ||
          field instanceof HTMLSelectElement
        )
      )
        return false;
      if (!field.name) continue;
      if (sensitive(field) || field.hasAttribute("dirname")) return false;
      if (textbox(field)) {
        fields++;
        continue;
      }
      if (
        field instanceof HTMLSelectElement ||
        (field instanceof HTMLInputElement && ["hidden", "checkbox", "radio"].includes(field.type))
      )
        continue;
      return false;
    }
    return fields > 0;
  };
  const safeSubmit = (node) =>
    node instanceof HTMLButtonElement && node.type === "submit" && safeForm(node.form);
  const actionable = (node) =>
    node instanceof HTMLElement &&
    node.matches(controlQuery) &&
    !node.closest("[aria-disabled=true]") &&
    (textbox(node) ||
      selectControl(node) ||
      fileControl(node) ||
      safeSubmit(node) ||
      (!node.closest(privateElements) &&
        !node.matches("input,textarea") &&
        !(node instanceof HTMLButtonElement && node.form))) &&
    !node.matches(":disabled") &&
    (node.localName === "a" || !node.matches("[href]")) &&
    (node.localName !== "a" || /^https?:\/\//.test(node.href)) &&
    !node.matches("[download]") &&
    visible(node) &&
    getComputedStyle(node).pointerEvents !== "none" &&
    [...node.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0);

  if (operation === "debug_hit") {
    const target = document.elementFromPoint(selector.x, selector.y);
    if (!target || target.closest("iframe,frame,object,embed,[contenteditable]"))
      return fail("control_not_actionable");
    // A label can forward trusted activation to an associated control outside its subtree.
    const control = target.closest(controlQuery) || target.closest("label")?.control;
    if (control && (sensitive(control) || fileControl(control) || !actionable(control)))
      return fail("control_not_actionable");
    return result(null);
  }

  const selectorFor = (node) => {
    const path = [];
    for (let part = node; part && path.length < 16; part = part.parentElement) {
      if (/^[A-Za-z_][A-Za-z0-9_-]{0,99}$/.test(part.id)) {
        const id = `#${CSS.escape(part.id)}`;
        if (document.querySelectorAll(id).length === 1) return [id, ...path].join(" > ");
      }
      let n = 1;
      let visited = 0;
      for (
        let sibling = part.previousElementSibling;
        sibling;
        sibling = sibling.previousElementSibling
      ) {
        if (++visited > 1500) return;
        if (sibling.localName === part.localName) n++;
      }
      path.unshift(`${CSS.escape(part.localName)}:nth-of-type(${n})`);
      if (part === document.documentElement) return path.join(" > ");
    }
  };
  const plain = (value) => value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "");
  const describe = (node) => ({
    label: plain(
      node.getAttribute("aria-label")?.trim().slice(0, 128) ||
        (textbox(node) || selectControl(node) || fileControl(node)
          ? [...(node.labels || [])]
              .slice(0, 5)
              .map((label) => textFrom(label, 128, 120).text)
              .join(" ")
              .slice(0, 128) ||
            node.getAttribute("placeholder")?.trim().slice(0, 128) ||
            ""
          : textFrom(node, 128, 120).text),
    ),
    role: textbox(node)
      ? "textbox"
      : selectControl(node)
        ? "combobox"
        : fileControl(node)
          ? "file"
          : node.localName === "a" || node.getAttribute("role") === "link"
            ? "link"
            : "button",
  });
  if (operation === "controls") {
    const controls = [];
    const nodes = document.querySelectorAll(controlQuery);
    const start = controlOffset ?? 0;
    if (!Number.isSafeInteger(start) || start < 0) return fail("unsupported");
    const end = Math.min(start + 300, nodes.length);
    const encoder = new TextEncoder();
    let bytes = 0;
    let i = start;
    for (; i < end && controls.length < 40; i++) {
      const node = nodes[i];
      if (!actionable(node)) continue;
      const css = selectorFor(node);
      if (!css || css.length > 256) continue;
      const control = { selector: css, ...describe(node) };
      const size = encoder.encode(JSON.stringify(control)).length + 1;
      if (bytes + size > 11_500) break;
      bytes += size;
      controls.push(control);
    }
    return result({ controls, next_offset: i < nodes.length ? i : null });
  }
  if (
    ![
      "click",
      "fill",
      "press_key",
      "hover",
      "select_option",
      "wait_for_element",
      "choose_file",
      "inspect_styles",
      "debug_key_target",
    ].includes(operation)
  )
    return fail("unsupported");
  if (typeof selector !== "string" || !selector.trim() || selector.length > 256) {
    return fail("invalid_selector");
  }
  if (operation === "wait_for_element" || operation === "inspect_styles") {
    // Allow ordinary ID/class/tag queries and simple combinators. Do not let an existence check
    // become a probe for protected field attributes, user state or selectors in :has().
    const simple = "(?:[A-Za-z][0-9A-Za-z_-]*)?(?:[.#][A-Za-z_][0-9A-Za-z_-]*)*";
    // Inspection also accepts the exact positional path emitted by list_controls.
    const positional = String.raw`[A-Za-z][0-9A-Za-z_-]*:nth-of-type\([1-9]\d{0,3}\)`;
    const part = operation === "inspect_styles" ? `(?:${positional}|${simple})` : simple;
    if (
      !new RegExp(`^${part}(?:\\s*>\\s*${part}|\\s+${part})*$`).test(selector.trim()) ||
      selector
        .trim()
        .split(/\s*>\s*|\s+/)
        .some((item) => !item)
    )
      return fail("invalid_selector");
  }
  let matches;
  try {
    matches = document.querySelectorAll(selector);
  } catch {
    return fail("invalid_selector");
  }
  if (operation === "wait_for_element") {
    if (matches.length > 1) return fail("ambiguous_control");
    return result({
      found: matches.length === 1 && !matches[0].closest(privateElements) && visible(matches[0]),
    });
  }
  if (matches.length === 0) return fail("control_not_found");
  if (matches.length !== 1) return fail("ambiguous_control");
  if (operation === "inspect_styles") {
    const target = matches[0];
    if (target.closest(privateElements)) return fail("control_not_actionable");
    const control = describe(target);
    if (control.label !== expectedLabel || control.role !== expectedRole)
      return fail("control_not_actionable");
    const computed = getComputedStyle(target);
    const styles = {};
    const allowed = {
      display: [
        "none",
        "block",
        "inline",
        "inline-block",
        "flex",
        "inline-flex",
        "grid",
        "inline-grid",
        "table",
        "table-row",
        "table-cell",
        "list-item",
        "contents",
        "flow-root",
      ],
      visibility: ["visible", "hidden", "collapse"],
      position: ["static", "relative", "absolute", "fixed", "sticky"],
      pointerEvents: ["auto", "none"],
      overflowX: ["visible", "hidden", "clip", "scroll", "auto"],
      overflowY: ["visible", "hidden", "clip", "scroll", "auto"],
    };
    for (const [key, list] of Object.entries(allowed))
      if (list.includes(computed[key])) styles[key] = computed[key];
    if (/^(?:0(?:\.\d{1,6})?|1)$/.test(computed.opacity)) styles.opacity = computed.opacity;
    if (/^(?:auto|-?\d{1,10})$/.test(computed.zIndex)) styles.zIndex = computed.zIndex;
    return result({ styles });
  }
  if (!actionable(matches[0])) return fail("control_not_actionable");
  const control = describe(matches[0]);
  if (control.label !== expectedLabel || control.role !== expectedRole)
    return fail("control_not_actionable");
  const target = matches[0];
  if (operation === "debug_key_target") {
    return textbox(target) &&
      document.activeElement === target &&
      !(
        key === "Enter" &&
        target instanceof HTMLInputElement &&
        target.form &&
        !safeForm(target.form)
      )
      ? result(null)
      : fail("control_not_actionable");
  }
  if (operation === "hover") {
    const init = { bubbles: true, composed: true };
    target.dispatchEvent(new PointerEvent("pointerover", { ...init, pointerType: "mouse" }));
    if (location.href === url && target.isConnected && actionable(target)) {
      target.dispatchEvent(new MouseEvent("mouseover", init));
    }
    return result({ dispatched: true });
  }
  if (operation === "select_option") {
    if (control.role !== "combobox" || typeof text !== "string" || !text || text.length > 128)
      return fail("control_not_actionable");
    // Match the visible label, never the option value. Cap the scan before inspecting labels.
    if (target.options.length > 250) return fail("control_not_actionable");
    const matching = [...target.options].filter(
      (option) =>
        !option.matches(":disabled") &&
        !option.closest("[hidden],[inert],[aria-hidden=true]") &&
        plain(option.label.trim()) === text,
    );
    if (!matching.length) return fail("control_not_found");
    if (matching.length !== 1) return fail("ambiguous_control");
    const option = matching[0];
    target.selectedIndex = option.index;
    target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    if (location.href === url && target.isConnected && actionable(target)) {
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const matched =
      location.href === url &&
      target.isConnected &&
      actionable(target) &&
      option.isConnected &&
      target.options[target.selectedIndex] === option;
    return result({ dispatched: true, matched });
  }
  if (operation === "choose_file") {
    if (
      control.role !== "file" ||
      text != null ||
      key != null ||
      typeof target.showPicker !== "function"
    )
      return fail("control_not_actionable");
    try {
      target.showPicker();
      return result({ dispatched: true });
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "NotAllowedError") {
        return fail("control_not_actionable");
      }
      // Native file selection needs the user's activation. Point them to the original field
      // without injecting styles or replacing their selection.
      if (location.href !== url || !target.isConnected || !actionable(target)) {
        return fail("control_not_actionable");
      }
      target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      if (location.href !== url || !target.isConnected || !actionable(target)) {
        return fail("control_not_actionable");
      }
      target.focus({ preventScroll: true });
      return fail("file_picker_requires_user");
    }
  }
  if (operation === "click") {
    if (control.role !== "link" && control.role !== "button") return fail("control_not_actionable");
    target.click();
    return result({ dispatched: true });
  }
  if (operation === "fill") {
    if (
      control.role !== "textbox" ||
      typeof text !== "string" ||
      text.length > 1000 ||
      (target.maxLength >= 0 && text.length > target.maxLength) ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)
    ) {
      return fail("control_not_actionable");
    }
    const prototype =
      target instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    // Use the fixed native setter and emit one input event. Never read the original value.
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, text);
    target.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        composed: true,
        inputType: "insertReplacementText",
        data: text,
      }),
    );
    // A listener may rewrite or replace the field. Report only a matching boolean.
    if (location.href === url && target.isConnected && actionable(target)) {
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const matched =
      location.href === url &&
      target.isConnected &&
      actionable(target) &&
      Object.getOwnPropertyDescriptor(prototype, "value").get.call(target) === text;
    return result({ dispatched: true, matched });
  }
  if (control.role === "file" || control.role === "combobox") return fail("control_not_actionable");
  const keys = {
    Enter: "Enter",
    Escape: "Escape",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    Home: "Home",
    End: "End",
    Backspace: "Backspace",
    Delete: "Delete",
    Tab: "Tab",
  };
  if (!Object.hasOwn(keys, key)) return fail("unsupported");
  const options = { key: keys[key], code: key, bubbles: true, composed: true, cancelable: true };
  target.dispatchEvent(new KeyboardEvent("keydown", options));
  if (location.href === url && target.isConnected && actionable(target)) {
    target.dispatchEvent(new KeyboardEvent("keyup", options));
  }
  return result({ dispatched: true });
}
