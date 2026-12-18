import type { ModelDisplay } from "@shared/composer/composerModel";

function modelLabel({ model }: ModelDisplay) {
  const match = /^gpt[- ](.+)$/iu.exec(model);
  if (!match) return model;
  const name = match[1]!
    .split("-")
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
  return `GPT-${name}`;
}

export function didChangeModel(from: ModelDisplay | undefined, to: ModelDisplay | undefined) {
  return Boolean(from && to && from.model !== to.model);
}

export function ModelChangeNotice({ from, to }: { from: ModelDisplay; to: ModelDisplay }) {
  return (
    <div
      className="chat-model-change"
      role="status"
      aria-label={`模型已从 ${modelLabel(from)} 更改为 ${modelLabel(to)}`}
    >
      <span className="chat-model-change-line" aria-hidden="true" />
      <span className="chat-model-change-content">
        <svg className="chat-model-change-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" stroke="currentColor" strokeWidth="1.5" />
          <path d="m4.5 7.5 7.5 4 7.5-4M12 11.5V21" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>
          模型已从 {modelLabel(from)} 更改为 {modelLabel(to)}
        </span>
        <svg className="chat-model-change-info" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.25" />
          <path
            d="M8 7.1v4M8 4.8h.01"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </span>
      <span className="chat-model-change-line" aria-hidden="true" />
    </div>
  );
}
