import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import "./hover-tag.css";

// One floating label per window. Rows with a rich preview do not opt in.
export function HoverTagLayer() {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tip = ref.current!;
    let anchor: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => clearTimeout(timer);
    const close = () => {
      clear();
      observer.disconnect();
      if (anchor?.getAttribute("aria-describedby")?.split(/\s+/).includes(id)) {
        const rest = anchor
          .getAttribute("aria-describedby")!
          .split(/\s+/)
          .filter((token) => token !== id)
          .join(" ");
        if (rest) anchor.setAttribute("aria-describedby", rest);
        else anchor.removeAttribute("aria-describedby");
      }
      anchor = null;
      tip.hidePopover?.();
      tip.hidden = true;
    };
    const eligible = (el: HTMLElement) =>
      el.isConnected &&
      !el.closest(
        '[hidden],[inert],:disabled,[data-project-preview-open],[aria-expanded="true"]:is(button):not([data-hover-expanded="allow"])',
      ) &&
      !(el instanceof HTMLButtonElement && el.popoverTargetElement?.matches(":popover-open"));
    const observer = new MutationObserver(() => {
      if (anchor && !eligible(anchor)) close();
    });
    const target = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>("[data-hover-tag]") : null;
    const show = (el: HTMLElement, delay: number) => {
      if (anchor === el && !tip.hidden) {
        clear();
        return;
      }
      close();
      if (!eligible(el)) return;
      anchor = el;
      timer = setTimeout(() => {
        if (!eligible(el)) return close();
        const label = el.dataset.hoverTag!;
        tip.dataset.kind = el.dataset.hoverKind ?? "";
        const key =
          el.dataset.hoverKey ??
          (el.closest('[data-control-shortcuts="on"]') ? el.dataset.hoverFocusKey : undefined);
        tip.querySelector("span")!.textContent = label;
        const badge = tip.querySelector("kbd")!;
        badge.textContent = key ?? "";
        badge.hidden = !key;
        tip.hidden = false;
        tip.showPopover?.();
        const box = el.getBoundingClientRect();
        const gutter = 6,
          width = tip.offsetWidth,
          height = tip.offsetHeight;
        tip.style.left = `${Math.max(gutter, Math.min(box.left + (box.width - width) / 2, window.innerWidth - width - gutter))}px`;
        const above = box.top - height - gutter;
        tip.style.top = `${Math.max(gutter, Math.min(above >= gutter ? above : box.bottom + gutter, window.innerHeight - height - gutter))}px`;
        if (key || el.getAttribute("aria-label") !== label)
          el.setAttribute(
            "aria-describedby",
            [el.getAttribute("aria-describedby"), id].filter(Boolean).join(" "),
          );
        // Watch only the active control and its ancestors, not streamed transcript subtrees.
        for (let node: HTMLElement | null = el; node; node = node.parentElement)
          observer.observe(node, {
            childList: true,
            attributes: true,
            attributeFilter: ["hidden", "inert", "disabled", "aria-expanded"],
          });
      }, delay);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (e.target instanceof Node && tip.contains(e.target)) {
        clear();
        return;
      }
      const el = target(e.target);
      if (el && target(e.relatedTarget) !== el) show(el, 300);
    };
    const out = (e: PointerEvent) => {
      if (
        !anchor ||
        (e.relatedTarget instanceof Node &&
          (tip.contains(e.relatedTarget) || anchor.contains(e.relatedTarget)))
      )
        return;
      if (e.target instanceof Node && (anchor.contains(e.target) || tip.contains(e.target))) {
        clear();
        timer = setTimeout(close, 120);
      }
    };
    const focus = (e: FocusEvent) => {
      const el = target(e.target);
      if (el?.matches(":focus-visible")) show(el, 0);
    };
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && anchor) {
        if (!tip.hidden) {
          e.preventDefault();
          e.stopPropagation();
        }
        close();
      }
    };
    const abort = new AbortController();
    const opts = { capture: true, signal: abort.signal };
    document.addEventListener("pointerover", over, opts);
    document.addEventListener("pointerout", out, opts);
    document.addEventListener("focusin", focus, opts);
    document.addEventListener("focusout", close, opts);
    document.addEventListener("pointerdown", close, opts);
    document.addEventListener("click", close, opts);
    document.addEventListener("keydown", keydown, opts);
    document.addEventListener("scroll", close, opts);
    window.addEventListener("resize", close, opts);
    window.addEventListener("blur", close, opts);
    return () => {
      abort.abort();
      close();
    };
  }, [id]);
  return createPortal(
    <div ref={ref} id={id} className="hover-tag" popover="manual" role="tooltip" hidden>
      <span />
      <kbd hidden />
    </div>,
    document.body,
  );
}
