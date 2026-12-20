import { filePaths } from "./filePaths";
import { fileColors } from "./fileIcons";
export { fileIcon } from "./fileIcons";
import type { ReactNode } from "react";
import { sourceFileGlyphs } from "./sourceFileGlyphs";
const chatBubble = (
  <path d="M21.8 11.6c0 5.1-4.4 9.2-9.8 9.2a10.3 10.3 0 0 1-4.5-1l-4.1 1.3a.55.55 0 0 1-.69-.7l1.2-3.7a8.8 8.8 0 0 1-1.71-5.1C2.2 6.5 6.6 2.4 12 2.4s9.8 4.1 9.8 9.2Z" />
);
const marks = {
  browser: (
    <>
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18" />
    </>
  ),
  back: <path d="m14 6-6 6 6 6" />,
  forward: <path d="m10 6 6 6-6 6" />,
  reload: <path d="M20 5v5h-5m5-1a8 8 0 1 0 0 6" />,
  tools: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M15 4v16" />
    </>
  ),
  chat: chatBubble,
  sidechat: (
    <>
      {chatBubble}
      <path d="M9 11h6m-3-3v6" />
    </>
  ),
  subagents: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" />
      <circle cx="9" cy="7" r="4" />
    </>
  ),
  agent: (
    <>
      <rect x="4" y="7" width="16" height="13" rx="4" />
      <path d="M12 7V4m-2 0h4M8.5 13h.01m7 0h.01M10 17h4M2 12v3m20-3v3" />
    </>
  ),
  "agent-person": (
    <>
      <circle cx="12" cy="7" r="3.5" />
      <path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1" />
    </>
  ),
  "agent-spark": (
    <path d="M12 3c.8 5.1 3.9 8.2 9 9-5.1.8-8.2 3.9-9 9-.8-5.1-3.9-8.2-9-9 5.1-.8 8.2-3.9 9-9Z" />
  ),
  server: (
    <>
      <rect x="3" y="4" width="18" height="6" rx="2" />
      <rect x="3" y="14" width="18" height="6" rx="2" />
      <path d="M7 7h.01M7 17h.01m4-10h6m-6 10h6" />
    </>
  ),
  sources: (
    <>
      <circle cx="5" cy="18" r="2.5" />
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="19" cy="6" r="2.5" />
      <path d="m7 16.5 3-3m4-3 3-3" />
    </>
  ),
  changes: (
    <>
      <circle cx="7" cy="5" r="2" />
      <circle cx="7" cy="19" r="2" />
      <circle cx="17" cy="8" r="2" />
      <path d="M7 7v10m0-3c5 0 10-1 10-4" />
    </>
  ),
  "turn-review": (
    <>
      <rect x="4" y="3" width="16" height="18" rx="3" />
      <path d="M9 9h6m-3-3v6m-3 4h6" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="13" height="14" rx="2" />
      <path d="M4 16V5a2 2 0 0 1 2-2h10" />
    </>
  ),
  terminal: (
    <>
      <rect x="2.5" y="4" width="19" height="16" rx="3" />
      <path d="m7 9 3 3-3 3m6 0h4" />
    </>
  ),
  folders: (
    <path d="M2 10a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM7 5a2 2 0 0 1 2-2h4l2 2h5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2" />
  ),
  fileSearch: (
    <path d="M10 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8l5 5v3M12 3v6h6M20 16a4 4 0 1 1-8 0 4 4 0 1 1 8 0zm-1 3 3 3" />
  ),
  more: <path d="M5 12h.1M12 12h.1M19 12h.1" strokeWidth="3" />,
  files: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
  file: <path d="M5 3h9l5 5v13H5z M14 3v5h5" />,
  react: <path fill="currentColor" stroke="none" d={sourceFileGlyphs.react} />,
  typescript: <path fill="currentColor" stroke="none" d={sourceFileGlyphs.typescript} />,
  javascript: <path fill="currentColor" stroke="none" d={sourceFileGlyphs.javascript} />,
  python: <path fill="currentColor" stroke="none" d={sourceFileGlyphs.python} />,
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <circle cx="15" cy="9" r="2" />
      <path d="m4 13 4-4 10 11" />
    </>
  ),
  "open-file": (
    <path d="M11 18H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v5m-2 3v7m-3.5-3.5h7" />
  ),
  blank: <rect x="4" y="4" width="16" height="16" rx="3" />,
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  add: <path d="M12 5v14M5 12h14" />,
  expand: <path d="M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7" />,
  restore: <path d="M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7" />,
  "return-key": <path d="M19 5v6a3 3 0 0 1-3 3H5m5-5-5 5 5 5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
} satisfies Record<string, ReactNode>;
const documents = {
  word: ["#41a5ee", "#185abd", "#103f91", "M3.1 9.1 4.7 15l1.8-5.9L8.3 15l1.6-5.9"],
  excel: ["#33b879", "#168251", "#085235", "M4.4 9.1 8.6 15m0-5.9L4.4 15"],
  slides: ["#ff9366", "#dc532c", "#b83417", "M4.8 15V9h2.5a1.9 1.9 0 0 1 0 3.8H4.8"],
};
type IconName = keyof typeof marks | keyof typeof filePaths;
export function ToolIcon({
  name,
  className,
  file = false,
}: {
  name: IconName;
  className?: string;
  file?: boolean;
}) {
  const document =
    file && Object.hasOwn(documents, name) ? documents[name as keyof typeof documents] : undefined;
  return (
    <svg
      className={className}
      style={file ? { color: fileColors.get(name) } : undefined}
      aria-hidden="true"
      focusable="false"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {file && name === "pdf" ? (
        <g stroke="none">
          <path fill="#ea3239" d="M5 1h10l6 6v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Z" />
          <path fill="#ffadb0" d="M15 1v4a2 2 0 0 0 2 2h4Z" />
          <path
            d="M6 18c-1-1.7 7.8-5 11-4 3 .9.1 3.4-3.3-.1C10.5 10.6 9 5.8 11 5.4c3.1-.6-1.7 15.5-5 12.6Z"
            fill="none"
            stroke="white"
            strokeWidth="1.4"
          />
        </g>
      ) : document ? (
        <g stroke="none">
          <rect x="6" y="2" width="17" height="20" rx="2.3" fill={document[0]} />
          <path d="M6 7h17v12H6z" fill={document[1]} />
          <path d="M6 14h17v6q0 2-2 2H8q-2 0-2-2Z" fill={document[2]} />
          {name === "excel" ? (
            <path d="M15 2v20M6 12h17m-17 5h17" stroke="#fff" opacity=".37" strokeWidth=".9" />
          ) : name === "word" ? (
            <path stroke="white" opacity=".8" strokeWidth="1.25" d="M14 8h6m-6 4h6m-6 4h6" />
          ) : (
            <circle cx="17" cy="12" r="4" fill="#fff" opacity=".6" />
          )}
          <rect x="1.6" y="6.7" width="12" height="12" rx="1.6" fill="#000" opacity=".18" />
          <rect x=".5" y="6" width="12" height="12" rx="1.6" fill={document[1]} />
          <path d={document[3]} stroke="white" strokeWidth="1.55" fill="none" />
        </g>
      ) : name in filePaths ? (
        <path strokeWidth="2" d={filePaths[name as keyof typeof filePaths]} />
      ) : (
        marks[name as keyof typeof marks]
      )}
    </svg>
  );
}
