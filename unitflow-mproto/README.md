# UnitFlow M-Proto Plugin for OpenAI Codex CLI & Codex Desktop App

> **Release Tier**: Level-2 Self-Contained Client-App Plugin (built on Level-1 `mcp-unitflow`, unified `UnitFlowCore`, and `unitflow-ui`, following the Antigravity CLI self-contained bundle philosophy).

## What Is Included

- `.codex-plugin/plugin.json` & `plugin.json` — Codex CLI/App plugin manifest
- `.mcp.json` & `config.toml.example` — Zero-hardcoded-path MCP `stdio` registration + optional Web UI companion settings
- `marketplace.example.json` — Local `.agents/plugins/marketplace.json` discovery entry
- `AGENTS.md` — Codex-native UnitFlow M-Proto guardrails
- `skills/unitflow-mproto/SKILL.md` & `agents/unitflow-auditor.md` — Execution skill & blind-first independent auditor protocol
- `bin/launch-mcp-unitflow.mjs` — Self-contained launcher resolving bundled `vendor/mcp-unitflow`, `vendor/UnitFlowCore`, and `vendor/unitflow-ui`

## Build & Verify Self-Contained Bundle

From the repository root (after ensuring `UnitFlowCore` runtime dependencies `acorn`, `semver`, `zod` are installed):

```bash
node ./scripts/build-client-plugins.mjs --only codex
node ./scripts/build-client-plugins.mjs --only codex --check
```

## Platform Execution Tiers

| Platform | MCP Startup & Web UI | OS Sandbox Confinement |
| :--- | :--- | :--- |
| **Linux** | Full support (`bwrap-emptyroot-netns` enabled by default) | Empty-root Linux bubblewrap + `--unshare-net` + `--cap-drop ALL` |
| **macOS** | MCP + Web UI supported | Requires Docker offline backend for OS-level network/root confinement; native execution uses fallback isolation |
| **Windows** | MCP + Web UI startup supported | Full sandboxed shell execution requires WSL2 (Linux) or Docker backend |

## Quick Install

### Option 1: Codex CLI / App `~/.codex/config.toml`

Copy the snippet from `config.toml.example` into `~/.codex/config.toml` and point `args` to your built `bin/launch-mcp-unitflow.mjs`.

### Option 2: Codex Local Plugin Marketplace

Register `./client-plugins/codex/unitflow-mproto` in `.agents/plugins/marketplace.json` (see `marketplace.example.json`) and enable it via `/plugins`.

## Optional HTTP/HTTPS Web UI Console (Secret-Key + `uf_ck` Cookie + `127.0.0.1`-Only Settings)

By default the plugin runs pure `stdio` MCP with **zero ports opened**. To open the unified `unitflow-ui` Web Console (Codex Slate theme):

```bash
UNITFLOW_MPROTO_CONTROL_PORT=8787 \
UNITFLOW_MPROTO_UI_SECRET="your-strong-secret-key" \
node ./bin/launch-mcp-unitflow.mjs --web-ui
```

- **Authentication**: Sign in with your secret key (or `admin` / `ui_readonly` capability token) to establish an `HttpOnly; SameSite=Strict` (`+ Secure` under HTTPS) `uf_ck` session cookie cache.
- **Loopback-Only Settings**: The Settings tab, `GET/PATCH /v1/settings`, `PATCH /v1/config`, and controller actions are strictly enforced to direct `127.0.0.1` / `::1` loopback connections only (`403 SETTINGS_LOOPBACK_ONLY` for any remote IP or proxied request). Non-loopback clients operate strictly in read-only viewer mode.
- **HTTPS**: Set `UNITFLOW_MPROTO_TLS_CERT` and `UNITFLOW_MPROTO_TLS_KEY` (and optional `UNITFLOW_MPROTO_TLS_CA`).
