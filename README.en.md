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
  <a href="#codex-integration">Codex/ChatGPT Integration</a> ·
  <a href="#mobile">Mobile</a> ·
  <a href="#tech-stack">Tech Stack</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

---

<a id="features"></a>

## Features

- **Everyday coding**: Revisit conversations, plan tasks, queue messages, and approve commands. Work with plugins, Skills, file previews, a terminal, Git diffs, and worktrees.
- **Linked projects**: Link a local project to share conversations between CodexBun and Codex/ChatGPT.
- **Mobile access**: Create projects, start or resume conversations, follow live replies, and handle approval requests from your phone.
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
| Access your computer from your phone              | CodexBun mobile app         | Connect over a local network, a temporary tunnel, or your own HTTPS endpoint.                                               |
| Connect via Cloudflare Tunnel                     | cloudflared                 | Run the tunnel on your computer. Skip this if you already have another HTTPS endpoint.                                      |

### Installation and Launch

1. Run the installer and follow the prompts.
2. Launch CodexBun, then start a conversation or open a local project folder.

<a id="codex-integration"></a>

## Codex/ChatGPT Integration

Run both clients on the same device using the same system user and Codex account. Both clients use the same project folder. Linking a project does not copy or move files.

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

<a id="mobile"></a>

## Mobile

> **iOS is experimental.** Source code and a simulator smoke test are available, but there is no installable iPhone release yet. QR pairing and push notifications still need verification on a physical device.

On the desktop, open **Settings → CodexBun → Cross-device sessions** and choose a connection.

| When to use it                               | Connection                      | Getting connected                                                                                                    |
| -------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Both devices are on the same trusted network | **Local network**               | Select the desktop’s private IPv4 address and start local pairing. The connection lasts up to 12 hours.              |
| You need temporary remote access             | **Temporary public connection** | Install `cloudflared` on the desktop, start the tunnel, and wait for the address to be verified. No domain required. |
| You have a private network or a domain       | **Custom connection**           | [Set up HTTPS forwarding](#https), then save and verify the endpoint.                                                |

<a id="pair"></a>

### Pair your device

1. **Desktop:** Click **Generate QR code**.
2. **Mobile:** Scan the code, verify the host, and tap **Request pairing**.
3. **Desktop:** Enter the **six-digit code** shown on mobile and click **Confirm pairing**.

Keep the desktop app and connection running. Paired devices can view existing and future unarchived main conversations by default. Manage permissions, persistent pairing, and revocation on the same settings page.

<a id="https"></a>

### Connection setup and troubleshooting

<details>
<summary>Custom HTTPS endpoint · Tailscale, Cloudflare, or a VPS</summary>

1. Select **Custom connection**, expand **How to configure HTTPS forwarding**, and copy the listening address (default: `http://127.0.0.1:8790`).
2. Forward HTTPS and WSS on the same domain (for example, `mobile.example.com`) to the listening address. Both devices must be able to reach the domain and trust its certificate.
3. Click the pencil next to **Custom HTTPS address**. Enter your HTTPS address without a path or trailing slash, save it, and refresh the status to verify that the endpoint reaches this desktop.

[![Custom HTTPS address and listening address in the Mist Blue theme](./asset/screenshots/mobile-https-mist-blue.png)](./asset/screenshots/mobile-https-mist-blue.png)

Use HTTP only for the local forwarding target. Enter one HTTPS address in CodexBun. The mobile app uses the same host for WSS. Forward only the listening address, never the admin port or desktop bridge. Replace `8790` below with the port shown in Settings.

Pair again after changing the saved endpoint.

<details>
<summary>Tailscale Serve: private access</summary>

Connect both devices to the same tailnet and allow access from the mobile device. Run `tailscale serve status` on the desktop to check for existing routes, then run `tailscale serve localhost:8790`. Enable HTTPS if prompted. Keep the terminal open and use the printed HTTPS address without the trailing slash. No Funnel is needed. Press Ctrl+C to stop foreground forwarding.

</details>

<details>
<summary>Cloudflare Tunnel: a stable hostname</summary>

1. With your domain on Cloudflare, open **Networking → Tunnels**. Choose a tunnel connected to this desktop or create one and follow the instructions to run `cloudflared` locally. Keep the installation token private.
2. Under **Routes → Add route → Published application**, add a dedicated hostname such as `mobile.example.com`. Leave the path blank, select **HTTP**, and enter `127.0.0.1:8790` as the target.
3. Save the route and keep the connector running. Use `https://mobile.example.com` in CodexBun.

</details>

<details>
<summary>VPS: reverse SSH tunnel and Nginx</summary>

The VPS only proxies HTTPS and WebSocket traffic. It needs no second copy of CodexBun or `mobile-server`. On the VPS, `127.0.0.1` points to the VPS itself. Use a tunnel to reach the desktop.

**1. On the desktop**, start the tunnel with your SSH username and host. The VPS must allow remote port forwarding. Choose an unused port (`18790` here) and confirm the server does not force forwarded ports to bind to all interfaces.

```sh
ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:18790:127.0.0.1:8790 user@vps.example.com
```

Keep SSH running. On the VPS, verify that `18790` listens only on loopback. Do not open it in the public firewall. Closing SSH stops the tunnel.

**2. On the VPS**, point a dedicated hostname at the server and prepare an HTTPS site with a valid certificate. Add this mapping to the Nginx `http` block:

```nginx
map $http_upgrade $codexbun_connection {
    default upgrade;
    ''      close;
}
```

Configure the root path in the HTTPS `server` block. Check any existing `location /` first to avoid duplicating it or replacing another application.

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

**3. Verify the configuration** with `nginx -t` on the VPS. If it succeeds, reload Nginx and use the HTTPS address of the site for pairing.

</details>

</details>

<details>
<summary>Troubleshooting</summary>

For local connections, check the network adapter, guest network isolation, and local network permissions. Hiding the window in the system tray leaves temporary connections running. Stopping a temporary connection invalidates its pairing but preserves the saved endpoint.

| Symptom                                       | What to check                                                                                                        |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| HTTPS fails or returns 502                    | Check DNS and certificate trust on both devices, tunnel status, and the listening port.                              |
| The endpoint does not match this desktop      | `HEAD /v1/health` should return `204` with the correct `X-CodexBun-Instance` response header, not a login redirect.  |
| History loads but live updates fail           | Preserve paths, authorization and custom headers. Forward WebSocket upgrades and the upgrade response headers.       |
| Desktop checks pass but mobile cannot connect | Check private network access, policy, and certificate trust on mobile. Desktop checks do not use the mobile network. |

</details>

<details>
<summary>Ask an agent to help</summary>

Replace the bracketed values below. Handle sign-in, token entry, and pairing yourself.

```text
Follow the CodexBun README cross-device instructions to set up [Tailscale Serve / Cloudflare Tunnel / VPS + Nginx; choose one].
Desktop listening address: [address from Settings]. Endpoint: [HTTPS address or automatically assigned].
Start with read-only checks of routes and port usage. Explain changes and rollback steps for each device, then wait for my approval.
Do not read or print keys, tokens, or pairing codes. Do not overwrite other services or expose the admin port or desktop bridge.
Verify the HTTPS instance identity and WebSocket status separately. Report the address to enter and any checks still outstanding.
```

</details>

<a id="tech-stack"></a>

## Tech Stack

| Area              | Technology                         | Role                                                                                                                                                                            |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent engine      | Codex App Server                   | Manages conversations, model calls, and task execution.                                                                                                                         |
| Desktop           | TypeScript, React, Bun, Electrobun | React renders the UI, Bun runs the main process, and Electrobun provides the desktop window.                                                                                    |
| Mobile            | TypeScript, React Native, Expo     | React Native powers the UI. Expo provides native APIs such as camera access and notifications and generates the Android project. Expo Go is for on-device development previews. |
| Companion service | TypeScript, Bun                    | Pairs devices and syncs conversations over HTTP and WebSocket.                                                                                                                  |

<a id="roadmap"></a>

## Roadmap

- Track agent performance across tasks with built-in observability.
- Bring the desktop app to macOS and validate the iOS companion on physical devices.
- Add voice input.
