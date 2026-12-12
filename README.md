# SwarmHub

Cross-platform (**Windows & Linux**) desktop application for orchestrating autonomous AI coding agents across multiple laptops, evolved from [AI-Network-Flow](https://github.com/Asociatie-studenti-SA/AI-Network-Flow).

## Key Features

- **2-Option Landing Screen**: **Create Swarm** (Host / Orchestrator) and **Join Swarm** (Worker node), backed by a built-in **Prerequisite Doctor**.
- **Multi-Network Connectivity**:
  - **LAN Auto-Discovery**: UDP broadcast discovery (`:41234`) lists active swarms on your Wi-Fi/LAN for 1-click joining.
  - **Cloudflare Quick Tunnel**: Spawns `cloudflared` for an instant public HTTPS join code without an account or port forwarding.
  - **SSH Tunnels**: Host-side **SSH Reverse Tunnel (`-R`)** via a jump host/VPS and Worker-side **SSH Local Tunnel (`-L`)** directly to a host, supporting `~/.ssh/config` aliases and identity keys.
  - **Tailscale / ZeroTier**: Automatic detection of mesh VPN IPv4 addresses.
- **Configurable Pipelines & Brief Intake**:
  - Pick or create a GitHub repository (via `gh` CLI or URL), optionally import/drop a `README.md` and write a project description.
  - Presets (**Full Swarm**, **Fast Mode**, **Review-Only**, **Custom**) with toggleable stages (`spec → plan → build → review → merge`), judge count & pass threshold, max retries, auto-merge gate, and editable stage rules.
- **Hybrid Orchestrator**:
  - Auto-writes MCP configuration files for external IDEs (**Kiro**, **Claude Code**, **Cursor**, **Antigravity**, **Codex**, `.mcp.json`).
  - Optionally launches an **in-app Orchestrator AI CLI** seeded with your project brief and pipeline.
- **Zero-Friction Security & Isolation**:
  - Single `swarmhub_...` Invite Code & scannable QR code (contains no raw admin or HMAC secrets).
  - Host Approval queue (Manual, 6-Digit PIN, or GitHub Collaborator auto-approve) issuing per-worker tokens and unique **HMAC-SHA256** job signing secrets.
  - Dynamic worker slot scaling keeping a configurable RAM floor free (default `1536 MB`) with isolated `git worktree` execution and live log streaming.

## Architecture

- **`packages/core` (`@swarmhub/core`)**: Node.js (>= 22.5) engine using built-in `node:sqlite` (WAL mode, zero native C++ addons), `@modelcontextprotocol/sdk` (StreamableHTTP + stdio bridge), `@octokit/rest`, UDP discovery, tunnel managers, CLI adapters (`kiro-cli`, `claude`, `codex`, `gemini`, `cursor-agent`, `opencode`, `custom`), worker runner, and local control server.
- **`apps/desktop`**: Tauri v2 (Rust) shell supervising a single-file bundled `@swarmhub/core` sidecar (`dist/swarmhub-core.mjs`) + React 19 / Vite / Tailwind CSS v4 Mission Control UI.

## Prerequisites

- **Node.js >= 22.5.0** (provides built-in `node:sqlite`)
- **Git**
- **GitHub CLI (`gh`)** authenticated (`gh auth login && gh auth setup-git`) for repo listing, PRs, and collaborator auto-approval
- At least one AI CLI installed on worker laptops (`kiro-cli`, `claude`, `codex`, `gemini`, `cursor-agent`, `opencode`, or custom command)
- Optional: `cloudflared` (for Cloudflare Quick Tunnels), `ssh` (for SSH tunnels)

## Development

```bash
npm install
npm run typecheck
npm run test
npm run dev
```

`npm run dev` starts the `@swarmhub/core` control server on `127.0.0.1:47870` and the Vite UI on `http://127.0.0.1:1420`.

### Native Desktop Build (Tauri v2)

On Ubuntu/Debian Linux, install Tauri v2 system prerequisites once:

```bash
sudo apt update && sudo apt install -y \
  libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev \
  libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

Then run:

```bash
npm run tauri:dev
# or build installers (.exe / .msi / .AppImage / .deb):
npm run tauri:build
```

Cross-platform installers are also built automatically by `.github/workflows/release.yml` on `v*` tags or manual workflow dispatch.
