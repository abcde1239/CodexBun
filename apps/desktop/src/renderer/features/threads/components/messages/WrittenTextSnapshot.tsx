export function WrittenTextSnapshot({ text }: { text: string }) {
  return (
    <details className="written-text-snapshot">
      <summary>查看本回合写入的文本（快照）</summary>
      {text === "" ? (
        <p>写入的文本为空。</p>
      ) : (
        <pre tabIndex={0}>
          <code>{text}</code>
        </pre>
      )}
    </details>
  );
}
