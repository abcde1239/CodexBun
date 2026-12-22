import { createContext, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { selectMessages } from "@codexbun/presentation/locale";
import { parseExternalWebLink, type ExternalWebLink } from "@shared/computer/externalWebLink";
import { ContextActionMenu } from "@renderer/features/app/components/menus/ContextActionMenu";
import {
  copyMenuSelection,
  selectAllMenuText,
} from "@renderer/features/app/utils/ApplicationMenuEdit";
import { Notification } from "@renderer/features/app/components/Notification";
import { useTextSelection } from "./useTextSelection";
import { quoteText } from "./selectionSnapshot";
import "./selection.css";

const labels = selectMessages({
  "zh-CN": {
    add: "添加到对话",
    side: "在侧边聊天中提问",
    menu: "文本操作",
    search: "使用 Google 搜索",
    copy: "复制",
    all: "全选",
    failed: "无法复制选中的文字。",
  },
  "en-US": {
    add: "Add to chat",
    side: "Ask in side chat",
    menu: "Text actions",
    search: "Search with Google",
    copy: "Copy",
    all: "Select all",
    failed: "Could not copy selected text.",
  },
  "ja-JP": {
    add: "チャットに追加",
    side: "サイドチャットで質問",
    menu: "テキスト操作",
    search: "Google で検索",
    copy: "コピー",
    all: "すべて選択",
    failed: "選択したテキストをコピーできませんでした。",
  },
});
export const AskInSideChat = createContext<((quote: string) => void) | undefined>(undefined);
export type SelectionActions = {
  add?: (quote: string) => void;
  side?: (quote: string) => void;
  confirmLink?: (link: ExternalWebLink) => void;
};
// One listener per visible transcript, not per message. Keep transient UI out of the scroll layout.
export function TextSelection({
  viewport,
  actions,
}: {
  viewport: RefObject<HTMLDivElement | null>;
  actions: SelectionActions;
}) {
  const { popup, bar, dismiss } = useTextSelection(viewport, Boolean(actions.add || actions.side));
  const [failed, setFailed] = useState(false);
  if (!popup)
    return failed ? (
      <Notification type="error" onClose={() => setFailed(false)}>
        {labels.failed}
      </Notification>
    ) : null;
  const { selected } = popup;
  if (popup.kind === "menu") {
    const search =
      selected && actions.confirmLink && selected.text.length <= 1500
        ? parseExternalWebLink(
            "https://www.google.com/search?" + new URLSearchParams({ q: selected.text }),
          )
        : undefined;
    return (
      <ContextActionMenu
        textOnly
        anchor={popup.anchor}
        label={labels.menu}
        onDismiss={dismiss}
        items={[
          ...(search
            ? [{ action: "search", label: labels.search, run: () => actions.confirmLink?.(search) }]
            : []),
          ...(selected
            ? [
                {
                  action: "copy",
                  label: labels.copy,
                  shortcut: "Ctrl+C",
                  separator: !!search,
                  run: () => {
                    if (!copyMenuSelection({ range: selected.range })) setFailed(true);
                  },
                },
              ]
            : []),
          {
            action: "all",
            label: labels.all,
            shortcut: "Ctrl+A",
            run: () => selectAllMenuText({ editor: popup.body }),
          },
        ]}
      />
    );
  }
  const apply = (action: (quote: string) => void) => {
    dismiss();
    if (!viewport.current?.contains(popup.selected.body)) return;
    document.getSelection()?.removeAllRanges();
    action(quoteText(popup.selected.text));
  };
  return createPortal(
    <div
      ref={bar}
      className="selection-actions"
      role="group"
      aria-label={labels.menu}
      onMouseDown={(e) => e.preventDefault()}
    >
      {actions.add && (
        <button type="button" onClick={() => apply(actions.add!)}>
          {labels.add}
        </button>
      )}
      {actions.side && (
        <button type="button" onClick={() => apply(actions.side!)}>
          {labels.side}
        </button>
      )}
    </div>,
    document.body,
  );
}
