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
  <img src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Android-Companion-287D54?style=flat&logo=android&logoColor=white" alt="Android Companion" />
  <br />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Bun-18181B?style=flat&logo=bun&logoColor=white" alt="Bun" />
  <img src="https://img.shields.io/badge/Electrobun-5145A5?style=flat" alt="Electrobun" />
  <img src="https://img.shields.io/badge/Expo-000020?style=flat&logo=expo&logoColor=white" alt="Expo" />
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
  <a href="#mobile">跨端会话</a> ·
  <a href="#codex-integration">Codex/ChatGPT 兼容</a> ·
  <a href="#roadmap">后续计划</a>
</p>

---

<a id="features"></a>

## Features · 功能特性

- **日常编程**：历史会话、计划模式、消息排队、命令审批、插件与 Skills、文件预览、终端、Git 差异与工作树。
- **关联项目**：关联本地项目后，在 CodexBun 与 Codex/ChatGPT 之间共享会话。
- **Android 远程协作**：在手机上创建项目、发起或继续对话、查看实时回复并处理审批。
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

| 使用场景                        | 需要的组件              | 说明                                                                             |
| ------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| 通过 npm 安装或运行 Codex CLI   | Node.js + npm           | 安装器优先使用 WinGet，不可用时改用 npm。通过 `codex.cmd` 启动时需保留 Node.js。 |
| 查看代码差异、提交或创建工作树  | Git                     | —                                                                                |
| 电脑操控                        | cua-driver              | 可在 CodexBun 安装器中选装。                                                     |
| 连接浏览器标签页                | CodexBun Chromium 扩展  | 在需要连接的浏览器中安装并启用。                                                 |
| 从手机访问电脑                  | CodexBun Android 客户端 | 需要可从手机访问的 HTTPS / WSS 服务地址。                                        |
| 通过 Cloudflare Tunnel 连接手机 | cloudflared             | 在电脑上运行隧道。已有其他可用的公网入口时无需安装。                             |

### 安装与启动

1. 运行安装器，按提示完成安装。
2. 启动 CodexBun，新建会话或打开本地项目文件夹。

<a id="mobile"></a>

## Mobile · 移动端连接

移动端功能仍在开发中。

打开桌面端时，配对服务会自动启动。手机通过 HTTPS 读取列表和历史，通过 WSS 接收实时消息。连接期间请保持电脑、桌面端和隧道运行。

### 配置服务地址

1. 在 Cloudflare 命名隧道中，将域名转发至本机 `http://127.0.0.1:8790`。
2. 打开桌面端 **设置 → CodexBun → 跨端会话**，在「服务地址」中填写完整的 HTTPS 地址，例如 `https://mobile.example.com`，点击「保存地址」。
3. 确认页面显示「公网入口已连到本机」。如果刚调整过隧道配置，点击「刷新状态」重新检测。

### 扫码配对

1. **电脑端**：在「绑定手机」下点击「生成二维码」。
2. **手机端**：点击「扫描电脑配对码」，扫码并核对主机信息，点击「申请绑定」。
3. **电脑端**：在「提交手机配对码」中输入手机显示的 **6 位配对码**，点击「确认配对」。

### 设备权限管理

新绑定的设备默认可查看当前及后续添加的未归档主会话。在桌面端「已配对手机权限」中，可管理读取、新建项目、创建会话和切换权限模式的权限。通过「绑定管理」开启持久配对或撤销设备。更换服务域名后，手机需要重新扫码。

<a id="codex-integration"></a>

## Codex/ChatGPT 兼容

在同一台 Windows 电脑上，使用同一系统用户和 Codex 账号运行两个客户端。两端共用项目文件夹，关联项目不会复制或移动文件。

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

<a id="roadmap"></a>

## Roadmap · 后续计划

- 增加可观测性，跟踪智能体执行任务时的表现。
- 支持 macOS 桌面端和 iOS 移动端。
- 支持语音输入。
