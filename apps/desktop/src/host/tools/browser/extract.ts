// Keep the title plus one page of text within the browser result's 16 KiB budget,
// even if JSON escapes every code point as six bytes.
export const extractLimit = 2000;
export const extractTextEnd = 50_000;

// The isolated world retains only this fixed function. Each invocation reads
// rendered DOM text afresh, and never reads form values, page script state,
// attribute data, or documents inside frames.
export const browserExtractOperation = String.raw`(offset, limit, ceiling) => {
    let seen = 0;
    let text = "";
    let more = false;
    let scanLimited = false;
    let pending = "";
    let previousBlock;
    let visited = 0;
    let remaining = 250000;
    const end = Math.min(offset + limit, ceiling);
    const stop = Symbol();
    const blockOf = new WeakMap();
    const skip = "head, script, style, template, noscript, iframe, object, embed, canvas, " +
      "form, input, select, textarea, button, option, [contenteditable], " +
      "[role=textbox], [role=combobox], [role=spinbutton], [role=searchbox], [hidden]";
    const range = document.createRange();
    const hidden = (style) => {
      const security = style.getPropertyValue("-webkit-text-security");
      return style.display === "none" || style.opacity === "0" ||
        style.contentVisibility === "hidden" || (security && security !== "none");
    };
    let root = document;
    const candidates = document.querySelectorAll("main, [role=main], article");
    for (let i = 0; i < Math.min(candidates.length, 128); i++) {
      const candidate = candidates[i];
      if (candidate.closest(skip) || hidden(getComputedStyle(candidate)) || !candidate.checkVisibility({
        opacityProperty: true, visibilityProperty: true,
      })) continue;
      if (root === document) root = candidate;
      if (candidate.matches("main, [role=main]")) {
        root = candidate;
        break;
      }
    }
    if (root !== document) blockOf.set(root, root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (++visited > 12000) {
          scanLimited = true;
          throw stop;
        }
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (node.matches(skip)) return NodeFilter.FILTER_REJECT;
        const style = getComputedStyle(node);
        if (hidden(style)) return NodeFilter.FILTER_REJECT;
        const inline = style.display.startsWith("inline") || style.display === "contents";
        blockOf.set(node, inline ? blockOf.get(node.parentElement) : node);
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const emit = (character) => {
      if (seen === end) {
        more = true;
        throw stop;
      }
      if (seen >= offset) text += character;
      seen++;
    };
    try {
      for (let node; (node = walker.nextNode());) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.localName === "br" && getComputedStyle(node).visibility === "visible" && seen)
            pending = "\n";
          continue;
        }
        const parent = node.parentElement;
        if (!parent || !node.length || getComputedStyle(parent).visibility !== "visible") continue;
        const boundedLength = Math.min(remaining, node.length);
        range.setStart(node, 0);
        range.setEnd(node, boundedLength);
        if (Array.prototype.some.call(range.getClientRects(), (rect) => rect.width > 0 && rect.height > 0)) {
          const block = blockOf.get(parent);
          if (seen && block !== previousBlock) pending = "\n";
          previousBlock = block;
          for (const character of node.substringData(0, boundedLength)) {
            if (/\s/u.test(character)) {
              if (seen) pending ||= " ";
            } else {
              if (pending) emit(pending);
              pending = "";
              emit(character);
            }
          }
        } else if (boundedLength === node.length && node.length <= 32 && /^\s+$/.test(node.data) && seen) {
          // Collapsed whitespace between inline elements can have zero width.
          pending ||= " ";
        }
        remaining -= boundedLength;
        if (boundedLength < node.length || !remaining) {
          scanLimited = true;
          break;
        }
      }
    } catch (error) {
      if (error !== stop) throw error;
    }
    const nextOffset = more && end < ceiling ? end : null;
    return {
      title: document.title.slice(0, 512).replace(/[\uD800-\uDBFF]$/, ""),
      text,
      next_offset: nextOffset,
      truncated: nextOffset === null && (more || scanLimited),
    };
  }`;
