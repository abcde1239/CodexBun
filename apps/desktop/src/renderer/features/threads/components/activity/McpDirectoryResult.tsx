import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import type { McpDirectorySnapshot } from "../../hooks/useMcpDirectory";

export function McpDirectoryResult({ snapshot }: { snapshot: McpDirectorySnapshot }) {
  return (
    <section aria-label="本地 MCP 工具目录" role="status" className="chat-turn">
      <strong>MCP 工具目录 · 本地查询</strong>
      {snapshot.failed ? (
        <p>无法读取 MCP 工具目录。请重试 /mcp。</p>
      ) : !snapshot.rows ? (
        <LoadingSkeleton scene="resource-list" label="正在读取目录" />
      ) : !snapshot.rows.length ? (
        <p>没有已配置的 MCP 服务。</p>
      ) : (
        <ul>
          {snapshot.rows.map((row, i) => (
            <li key={`${row.name}:${i}`}>
              <strong>{row.name}</strong>：
              {row.unavailable ? "目录不可用" : row.tools.join("、") || "无工具"}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
