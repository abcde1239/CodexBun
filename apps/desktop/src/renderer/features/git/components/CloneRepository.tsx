import { useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
export function CloneRepository() {
  const [url, setUrl] = useState(""),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  return (
    <details className="environment-editor">
      <summary>克隆远端仓库</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setMessage("");
          try {
            const result = await (
              await getDesktopRpc()
            ).request.cloneRepository({ url, name }, { maxRequestTime: 300000 });
            setMessage(result ? `已克隆并登记：${result.path}。从侧栏打开项目。` : "已取消克隆。");
          } catch (error) {
            setMessage(error instanceof Error ? error.message : "克隆失败。");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          HTTPS／SSH 地址
          <input required disabled={busy} value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label>
          新文件夹名称
          <input required disabled={busy} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button disabled={busy}>{busy ? "正在克隆…" : "选择父目录并克隆"}</button>
        {busy && (
          <button
            type="button"
            onClick={() =>
              void getDesktopRpc()
                .then((rpc) => rpc.request.cancelRepositoryClone())
                .then(
                  () => setMessage("已请求停止；已下载的文件会保留，请核对目标目录。"),
                  () => setMessage("停止请求失败，请核对克隆状态。"),
                )
            }
          >
            停止克隆
          </button>
        )}
      </form>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
