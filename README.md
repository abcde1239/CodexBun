<p align="right">
  <a href="./README.en.md"><strong>Read in English →</strong></a>
</p>

<p align="center">
  <img src="asset/CodexBun-mobile.png" width="128" alt="CodexBun" />
</p>

<h1 align="center">CodexBun</h1>

<p align="center">
  由 Codex 驱动的轻量级编程智能体工作台。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Codex-18181B?style=flat" alt="Codex" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-61DAFB?style=flat&logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/React%20Native-61DAFB?style=flat&logo=react&logoColor=black" alt="React Native" />
  <img src="https://img.shields.io/badge/Bun-18181B?style=flat&logo=bun&logoColor=white" alt="Bun" />
  <img src="https://img.shields.io/badge/Electrobun-5145A5?style=flat" alt="Electrobun" />
</p>

<table align="center">
  <tr>
    <td align="center" width="50%">
      <a href="./asset/screenshots/desktop-light.png"><img width="100%" src="./asset/screenshots/desktop-light.png" alt="CodexBun 默认浅色界面：示例会话与文件变更" /></a>
      <br />
      <strong>默认</strong>
    </td>
    <td align="center" width="50%">
      <a href="./asset/screenshots/desktop-mist-blue.png"><img width="100%" src="./asset/screenshots/desktop-mist-blue.png" alt="同一示例会话在「蓝铅稿・雾蓝」浅色主题下的效果" /></a>
      <br />
      <strong>个性化主题</strong>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#features">功能特性</a> ·
  <a href="#getting-started">快速开始</a> ·
  <a href="#codex-integration">Codex/ChatGPT 兼容</a> ·
  <a href="#mobile">跨端会话</a> ·
  <a href="#tech-stack">技术栈</a> ·
  <a href="#roadmap">后续计划</a>
</p>

---

<a id="features"></a>

## Features · 功能特性

- **日常编程**：历史会话、计划模式、消息排队、命令审批、插件与 Skills、文件预览、终端、Git 差异与工作树。
- **关联项目**：关联本地项目后，在 CodexBun 与 Codex/ChatGPT 之间共享会话。
- **跨端协作**：在手机上创建项目、发起或继续对话、查看实时回复并处理审批。
- **电脑与浏览器操控**：通过 cua-driver 操作桌面应用，或使用 Chromium 扩展在选定的标签页中执行自动化操作、调试网页。
- **个性化工作区**：可调整配色、壁纸和透明度，插入背景图片创建主题，导入或导出主题包。

<a id="getting-started"></a>

## Getting Started · 快速开始

### 运行环境

#### 必需组件

| 组件      | 用途与检查方式                                                               |
| --------- | ---------------------------------------------------------------------------- |
| Codex CLI | 用于发起对话和执行任务。安装器会自动检测 Codex CLI，必要时提示安装最新版本。 |

#### 按需安装

| 使用场景                        | 需要的组件             | 说明                                                                             |
| ------------------------------- | ---------------------- | -------------------------------------------------------------------------------- |
| 通过 npm 安装或运行 Codex CLI   | Node.js + npm          | 安装器优先使用 WinGet，不可用时改用 npm。通过 `codex.cmd` 启动时需保留 Node.js。 |
| 查看代码差异、提交或创建工作树  | Git                    | —                                                                                |
| 电脑操控                        | cua-driver             | 可在 CodexBun 安装器中选装。                                                     |
| 连接浏览器标签页                | CodexBun Chromium 扩展 | 在需要连接的浏览器中安装并启用。                                                 |
| 从手机访问电脑                  | CodexBun 移动端        | 可通过局域网直连、临时隧道或自定义 HTTPS 地址连接。                              |
| 通过 Cloudflare Tunnel 连接手机 | cloudflared            | 在电脑上运行隧道。已有其他 HTTPS 入口时无需安装。                                |

### 安装与启动

1. 运行安装器，按提示完成安装。
2. 启动 CodexBun，新建会话或打开本地项目文件夹。

<a id="codex-integration"></a>

## Codex/ChatGPT 兼容

在同一台设备上，使用同一系统用户和 Codex 账号运行两个客户端。两端共用项目文件夹，关联项目不会复制或移动文件。

### 关联项目

打开 **设置 → 编码 → 项目**，在「Codex 项目与会话」中点击「查看项目」。

| 方向             | 操作                                         |
| ---------------- | -------------------------------------------- |
| Codex → CodexBun | 在官方 Codex 项目旁选择「关联到 CodexBun」。 |
| CodexBun → Codex | 在 CodexBun 本地项目旁选择「关联到 Codex」。 |

### 共享会话

在已关联的项目上开启「共享会话」，符合条件的现有会话和后续新建会话会加入关联的 Codex 项目。关闭后不再加入新会话，已共享的会话仍保留在 Codex 中。

### 会话占用保护

当 CodexBun 检测到其他应用持有会话写锁时，聊天区会显示占用提示，待写锁释放后可用。

<a id="mobile"></a>

## Mobile · 跨端会话

在桌面端打开 **设置 → CodexBun → 跨端会话**，按使用场景选择连接方式。

| 使用场景           | 连接方式         | 操作                                                                               |
| ------------------ | ---------------- | ---------------------------------------------------------------------------------- |
| 两端在同一可信网络 | **局域网直连**   | 选择桌面端的私网 IPv4，点击「启动局域网配对」。连接最长 12 小时。                  |
| 临时跨网络访问     | **临时公网连接** | 在桌面端安装 `cloudflared`，点击「启动临时隧道」，等待地址通过检测。无需自备域名。 |
| 已有私网或域名     | **自定义连接**   | [配置 HTTPS 转发](#https)，保存入口并刷新状态。                                    |

<a id="pair"></a>

### 扫码配对

1. **桌面端**：点击「生成二维码」。
2. **移动端**：扫码，核对主机后点击「申请绑定」。
3. **桌面端**：输入移动端显示的 **6 位配对码**，点击「确认配对」。

连接期间请保持桌面端和通道运行。新设备默认可查看现有及后续新增的未归档主会话。可在同一页调整设备权限、开启持久配对或撤销绑定。

<a id="https"></a>

### 连接配置与排查

<details>
<summary>自定义 HTTPS 入口 · Tailscale、Cloudflare 或自建 VPS</summary>

1. 选择 **自定义连接**，展开 **如何配置 HTTPS 转发**，复制「监听地址」（默认 `http://127.0.0.1:8790`）。
2. 将同一域名的 HTTPS 和 WSS 请求转发到监听地址。两端都要能访问该域名并信任证书。
3. 点击 **自定义 HTTPS 地址** 旁的编辑按钮，填入 HTTPS 地址（如 `https://mobile.example.com`），保存并刷新状态，确认入口已连到本机。

[![雾蓝主题下的跨端会话设置：自定义 HTTPS 地址与监听地址](./asset/screenshots/mobile-https-mist-blue.png)](./asset/screenshots/mobile-https-mist-blue.png)

本机转发可以用 HTTP。CodexBun 只需填写一个 HTTPS 地址，移动端会自动使用同一地址建立 WSS 连接。仅转发监听地址，不要公开管理端口或桌面桥。下方示例中的 `8790` 以设置页显示的端口为准。

更换固定地址后需要重新扫码。

<details>
<summary>Tailscale Serve：仅限私网</summary>

在桌面端运行 `tailscale serve status`，确认现有 HTTPS 根路径未被其他服务使用。然后运行：

```sh
tailscale serve localhost:8790
```

按提示启用 HTTPS。保持终端运行，复制输出中的 `https://设备名.网络名.ts.net` 地址（去掉末尾的 `/`），然后[配对](#pair)。两端都要保持 Tailscale 在线，访问规则须允许移动端连接。无需启用 Funnel。按 Ctrl+C 停止前台转发。

</details>

<details>
<summary>Cloudflare Tunnel：固定域名</summary>

1. 域名接入 Cloudflare 后，在控制台 **Networking → Tunnels** 选择已连接到这台桌面设备的隧道，或新建隧道并按提示在这台设备上运行 `cloudflared`。安装命令含令牌，不要发到聊天或仓库。
2. 在 **Routes → Add route → Published application** 添加专用子域名，例如 `mobile.example.com`。路径留空，服务类型选 **HTTP**，目标填 `127.0.0.1:8790`。
3. 保存路由，保持连接器在线。在 CodexBun 中使用 `https://mobile.example.com` [配对](#pair)。

</details>

<details>
<summary>自建 VPS：SSH 回连与 Nginx 反向代理</summary>

VPS 只负责 HTTPS 和 WebSocket 转发，无需再部署 CodexBun 或 `mobile-server`。VPS 的 `127.0.0.1` 指向 VPS 自己，因此要先建立到桌面端的通道。

```text
移动端 → HTTPS/WSS → VPS 上的 Nginx → 127.0.0.1:18790
                                      ↓ SSH 反向隧道
                              桌面端 127.0.0.1:8790
```

**1. 在桌面端建立回连。** 将 SSH 目标替换为自己的账号和主机。VPS 需要允许 SSH 远程端口转发。选用空闲端口（示例为 `18790`），确认服务端不会强制对所有网卡开放转发。

```sh
ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:18790:127.0.0.1:8790 user@vps.example.com
```

保持 SSH 运行。在 VPS 上确认 `18790` 仅监听回环地址，不要在防火墙中对外开放它。关闭 SSH 即断开回连。

**2. 在 VPS 上配置 Nginx。** 先将专用域名解析到 VPS，准备好有效证书和独立的 HTTPS 站点。在 Nginx 的 `http` 块中加入：

```nginx
map $http_upgrade $codexbun_connection {
    default upgrade;
    ''      close;
}
```

在该站点的 HTTPS `server` 块中配置根路径。已有 `location /` 时先核对用途，不要重复定义或覆盖其他应用。

```nginx
location / {
    proxy_pass http://127.0.0.1:18790;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $codexbun_connection;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 120s;
    client_max_body_size 16m;
}
```

**3. 验证并启用。** 在 VPS 上运行 `nginx -t`，通过后重载 Nginx。回到桌面端，用该站点的 HTTPS 地址[配对](#pair)。

</details>

</details>

<details>
<summary>连接排查</summary>

局域网连接失败时，先检查网卡选择、访客网络隔离和本地网络访问权限。隐藏到托盘不会停止临时连接。停止局域网配对或临时隧道后，临时绑定失效，原有固定地址仍保留。

| 现象                       | 检查项                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| HTTPS 不通或返回 502       | 两端的域名解析和证书、隧道是否在线、转发端口是否与监听地址一致。                              |
| 入口未指向本机             | `HEAD /v1/health` 应返回 `204`，并保留本机的 `X-CodexBun-Instance` 响应头，不能跳转到登录页。 |
| 能看历史但收不到实时更新   | 确认代理保留原路径、认证和自定义请求头，支持 WebSocket 升级并透传升级响应头。                 |
| 桌面检测通过但移动端连不上 | 桌面自检不经过移动网络。在移动端检查私网连接、访问规则和证书信任。                            |

</details>

<details>
<summary>交给 Agent 协助配置</summary>

复制以下内容，替换方括号中的信息。请自行完成登录、令牌输入和配对。

```text
请按 CodexBun README 的跨端会话说明配置 [Tailscale Serve / Cloudflare Tunnel / VPS + Nginx，选一项]。
桌面监听地址是 [设置页显示的地址]，期望入口是 [HTTPS 地址或自动分配]。
先只读检查现有路由和端口占用，列出两端分别需要的改动及回退方法，等我确认后再执行。
不要读取或输出密钥、令牌、配对码，不要覆盖其他服务、公开管理端口或桌面桥。
完成后分别核对 HTTPS 本机标识和 WebSocket 状态，告诉我应填写的地址及尚未验证的步骤。
```

</details>

<a id="tech-stack"></a>

## Tech Stack · 技术栈

| 模块       | 技术                               | 用途                                                                                                  |
| ---------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 智能体引擎 | Codex App Server                   | 管理会话、调用模型并执行任务。                                                                        |
| 桌面端     | TypeScript、React、Bun、Electrobun | React 渲染界面，Bun 运行主进程，Electrobun 提供桌面窗口。                                             |
| 移动端     | TypeScript、React Native、Expo     | React Native 渲染界面。Expo 提供相机、通知等原生能力，并生成 Android 工程。Expo Go 用于真机开发预览。 |
| 跨端服务   | TypeScript、Bun                    | 负责设备配对，并通过 HTTP 和 WebSocket 同步会话。                                                     |

<a id="roadmap"></a>

## Roadmap · 后续计划

- 增加可观测性，跟踪智能体执行任务时的表现。
- 支持 macOS 桌面端和 iOS 移动端。
- 支持语音输入。
