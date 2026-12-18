<p align="center">
  <img src="asset/CodexBun-mobile.png" width="128" alt="CodexBun" />
</p>

<h1 align="center">CodexBun</h1>

<p align="center">
  A coding assistant built with Bun, Electrobun, and Codex.<br />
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

<p align="center">
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#mobile">Mobile</a> ·
  <a href="#codex-integration">Codex/ChatGPT Integration</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

<!-- Product preview: one wide desktop screenshot followed by Android chat and approval views. -->

---

<a id="features"></a>

## Features

- **Everyday coding**: Revisit conversations, plan tasks, queue messages, and approve commands. Work with plugins, Skills, file previews, a terminal, Git diffs, and worktrees.
- **Linked projects**: Link projects to share conversations with Codex/ChatGPT.
- **Remote access on Android**: Follow replies as they stream in, create projects, start or continue conversations, and respond to approval requests from your phone.
- **Desktop and browser control**: Use cua-driver to interact with desktop apps or connect to browser tabs through the Chromium extension.
- **Workspace themes**: Adjust colors and opacity, use your own images as wallpaper, and import or export theme packs.

<a id="getting-started"></a>

## Getting Started

### Runtime Requirements

#### Required Components

| Component | Purpose and setup                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| Codex CLI | Runs conversations and tasks. The installer checks for the CLI and prompts you to install the latest version if needed. |

#### Optional Components

| Use case                                          | Component                   | Notes                                                                                                                       |
| ------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Install or run Codex CLI via npm                  | Node.js + npm               | The installer tries WinGet first, then falls back to npm. Keep Node.js installed if you launch the CLI through `codex.cmd`. |
| Review diffs, commit changes, or create worktrees | Git                         | —                                                                                                                           |
| Control desktop apps                              | cua-driver                  | Select this component in the CodexBun installer.                                                                            |
| Connect to browser tabs                           | CodexBun Chromium extension | Install and enable the extension in the browser you want to use.                                                            |
| Access your computer from your phone              | CodexBun for Android        | Your phone needs a service address it can reach over HTTPS and WSS.                                                         |
| Connect via Cloudflare Tunnel                     | cloudflared                 | Run the tunnel on your computer. Skip this if you already have a public endpoint.                                           |

### Installation and Launch

1. Run the installer and follow the prompts.
2. Open CodexBun and start a conversation, or open a local project folder to pick up where you left off.

<a id="mobile"></a>

## Mobile

The desktop app starts the pairing service automatically. The Android app uses HTTPS to fetch project lists, conversations, and chat history, and WSS to receive live updates. Keep your computer, the desktop app, and the tunnel running while connected.

### Configure the Service Address

1. In your named Cloudflare Tunnel, route your hostname to `http://127.0.0.1:8790` on your computer.
2. On the desktop, go to **Settings → CodexBun → Cross-device sessions**. Enter the full HTTPS URL, such as `https://mobile.example.com`, under **Service address** and click **Save address**.
3. Check that the page confirms the public endpoint connects to this computer. If you just changed the tunnel configuration, click **Refresh status** to check again.

### Pair with a QR Code

1. **Computer**: Under **Pair a phone**, click **Generate QR code**.
2. **Phone**: Tap **Scan computer pairing code**, scan the QR code, verify the computer details, and tap **Request pairing**.
3. **Computer**: Under **Enter phone pairing code**, enter the **six-digit code** shown on your phone and click **Confirm pairing**.

### Device Permissions

By default, a newly paired phone can view all unarchived main conversations, including those created later. On the desktop, use **Paired phone permissions** to control what the phone can read and whether it can create projects, start conversations, or switch permission modes. Under **Manage pairing**, you can enable persistent pairing or revoke access. If the service hostname changes, scan a new QR code to pair again.

<a id="codex-integration"></a>

## Codex/ChatGPT Integration

Run both clients on the same Windows computer under the same Windows user and Codex account. Both clients use the same project folder. Linking a project does not copy or move files.

### Link Projects

Go to **Settings → Coding → Projects** and click **View projects** under **Codex projects and conversations**.

| Direction        | Action                                                                            |
| ---------------- | --------------------------------------------------------------------------------- |
| Codex → CodexBun | Choose **Link to CodexBun** next to the project listed in the official Codex app. |
| CodexBun → Codex | Choose **Link to Codex** next to the local CodexBun project.                      |

### Share Conversations

Turn on **Share conversations** for a linked project to add eligible existing and future conversations to the corresponding Codex project. Turning it off stops new conversations from being shared. Previously shared conversations stay in Codex.

### Conversation Locking

When another app holds a write lock on a conversation, CodexBun displays a notice in the chat area. You can resume the conversation once the other app releases the lock.

<a id="roadmap"></a>

## Roadmap

- Add an observability layer to track how agents perform across tasks.
- Bring the desktop app to macOS and the mobile app to iOS.
