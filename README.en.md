<p align="right">
  <a href="./README.md"><strong>阅读中文版 →</strong></a>
</p>

<p align="center">
  <img src="asset/CodexBun-mobile.png" width="128" alt="CodexBun" />
</p>

<h1 align="center">CodexBun</h1>

<p align="center">
  A lightweight workbench for coding agents, powered by Codex.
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
      <a href="./asset/screenshots/desktop-light.png"><img width="100%" src="./asset/screenshots/desktop-light.png" alt="CodexBun in the default light theme, showing a sample conversation and file changes" /></a>
      <br />
      <strong>Default</strong>
    </td>
    <td align="center" width="50%">
      <a href="./asset/screenshots/desktop-mist-blue.png"><img width="100%" src="./asset/screenshots/desktop-mist-blue.png" alt="The same sample conversation with the Mist Blue theme applied" /></a>
      <br />
      <strong>Custom Theme</strong>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#mobile">Mobile</a> ·
  <a href="#codex-integration">Codex/ChatGPT Integration</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

---

<a id="features"></a>

## Features

- **Everyday coding**: Revisit conversations, plan tasks, queue messages, and approve commands. Work with plugins, Skills, file previews, a terminal, Git diffs, and worktrees.
- **Linked projects**: Link a local project to share conversations between CodexBun and Codex/ChatGPT.
- **Remote access on Android**: Create projects, start or resume conversations, follow live replies, and handle approval requests from your phone.
- **Desktop and browser control**: Use cua-driver to control desktop apps, or use the Chromium extension to automate and debug web pages in a tab you choose.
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
2. Launch CodexBun, then start a conversation or open a local project folder.

<a id="mobile"></a>

## Mobile

The Android app is still in development.

The pairing service starts automatically when you open CodexBun on your computer. The Android app fetches projects and conversation history over HTTPS and receives live updates over WSS. Keep your computer, the desktop app, and the tunnel running while connected.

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

- Track agent performance across tasks with built-in observability.
- Bring the desktop app to macOS and the mobile app to iOS.
- Add voice input.
