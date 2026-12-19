import { createInterface } from "node:readline";
import qr from "qrcode-terminal";
import type { pairingAccess } from "./access.ts";
import type { pairing } from "./session.ts";

export function startPairingCli(
  session: Pick<ReturnType<typeof pairing>, "invite" | "cancel" | "revoke" | "approve">,
  access: Pick<ReturnType<typeof pairingAccess>, "resumeSharing" | "pauseSharing">,
  { host, localOrigin, close }: { host: string; localOrigin: string; close: () => void },
) {
  const show = () => {
    const invitation = session.invite();
    qr.generate(JSON.stringify(invitation), { small: true }, (code) =>
      console.info(`用 CodexBun 内的相机扫码（两分钟内有效）：\n${code}`),
    );
  };
  console.info(
    `配对服务 ${localOrigin}，主机 ${host}。确认绑定即共享全部登记项目和未归档会话。unshare 暂停；share-all 恢复。输入 pair 生成二维码；cancel 拒绝；revoke 撤销已绑定手机；quit 退出。`,
  );
  const cli = createInterface({ input: process.stdin, output: process.stdout });
  cli.on("line", (line) => {
    const s = line.trim();
    if (s === "share-all") {
      console.info(access.resumeSharing() ? "已恢复现有绑定的项目访问。" : "请先在新版重新配对。");
    } else if (s === "unshare") {
      access.pauseSharing();
      console.info("已停止全部会话分享。");
    } else if (s === "pair") show();
    else if (s === "cancel") {
      session.cancel();
      console.info("已取消邀请。");
    } else if (s === "revoke") {
      session.revoke();
      console.info("已撤销授权。");
    } else if (s === "quit") cli.close();
    else if (/^approve \d{6}$/.test(s))
      console.info(
        session.approve(s.slice(8)) ? "已确认，等待手机领取。" : "请求不存在、已确认或已过期。",
      );
  });
  cli.on("close", close);
}
