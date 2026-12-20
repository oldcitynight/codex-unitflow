# UnitFlow M-Proto — OpenAI Codex Client Adapter (10-Slot Version Cluster)

Self-contained Level-2 plugin for **OpenAI Codex CLI & Codex Desktop App** bundling `UnitFlowCore`, `mcp-unitflow`, and `unitflow-ui` with zero hardcoded host paths and **10 long-span compatibility slots** covering `@openai/codex` `0.80.0` through `0.180.x`.

## 1. Choose Your Version Slot

Check your installed Codex version (`codex --version`) and pick the matching archive from `dist/lines/` (see `dist/lines/CODEX-COMPATIBILITY.json` and `dist/lines/SHA256SUMS.json`):

| Slot | Codex SemVer Range | Verified Real Binary | Default MCP Spec | Key Slot Adaptations |
| :---: | :--- | :---: | :---: | :--- |
| `0` | `>=0.170.0 <0.181.0` | `0.179.0` | `2025-11-25` | `mcp_optional_startup_grace_ms`, `.codex-plugin/`, `.mcp.json`, root `plugin.json` |
| `1` | `>=0.160.0 <0.170.0` | `0.169.1` | `2025-11-25` | `mcp_optional_startup_grace_ms`, `.codex-plugin/`, `.mcp.json`, root `plugin.json` |
| `2` | `>=0.150.0 <0.160.0` | `0.159.3` | `2025-06-18` | `mcp_optional_startup_grace_ms`, `.codex-plugin/`, `.mcp.json`, root `plugin.json` |
| `3` | `>=0.140.0 <0.150.0` | `0.149.1` | `2025-06-18` | `.codex-plugin/`, `.mcp.json`, `startup_timeout_sec` & `tool_timeout_sec` |
| `4` | `>=0.130.0 <0.140.0` | `0.139.0` | `2025-06-18` | `.codex-plugin/`, `.mcp.json`, `startup_timeout_sec` & `tool_timeout_sec` |
| `5` | `>=0.120.0 <0.130.0` | `0.129.0` | `2025-06-18` | Prunes `.codex-plugin/`; keeps `.mcp.json` + timeout keys |
| `6` | `>=0.110.0 <0.120.0` | `0.119.0` | `2025-03-26` | Prunes `.mcp.json` & `tool_timeout_sec`; keeps `startup_timeout_sec` |
| `7` | `>=0.100.0 <0.110.0` | `0.107.0` | `2025-03-26` | Minimal `command`/`args`/`env` `config.toml.example` |
| `8` | `>=0.90.0 <0.100.0` | `0.99.0` | `2024-11-05` | Minimal `command`/`args`/`env` `config.toml.example` (`2024-11-05`) |
| `9` | `>=0.80.0 <0.90.0` | `0.89.0` | `2024-11-05` | Legacy monolithic era (`2024-11-05`, `legacyTextOnly=true`) |

## 2. Install & Configure

1. Unpack your matching slot `.tgz` to a local directory (for example `~/.codex/plugins/unitflow-mproto`):

```bash
mkdir -p ~/.codex/plugins/unitflow-mproto
tar -xzf unitflow-mproto-codex-0.1.0-rc20.tgz \
  -C ~/.codex/plugins/unitflow-mproto --strip-components=1

node ~/.codex/plugins/unitflow-mproto/bin/launch-mcp-unitflow.mjs --print-compat
```

2. Copy the snippet from `~/.codex/plugins/unitflow-mproto/config.toml.example` into `~/.codex/config.toml`, replacing `<PLUGIN_DIR>` with the absolute path to `~/.codex/plugins/unitflow-mproto`.
   *(Note: if your slot includes top-level `mcp_optional_startup_grace_ms = 1500`, place it before any `[table]` section header in `config.toml`.)*

3. Verify Codex sees the MCP server:

```bash
codex mcp list
```

## 3. Optional Companion Web UI

Uncomment the optional Web UI env vars under `[mcp_servers.unitflow_mproto.env]` in `config.toml` (`UNITFLOW_MPROTO_WEB_UI`, `UNITFLOW_MPROTO_CONTROL_PORT`, `UNITFLOW_MPROTO_UI_SECRET`) to launch the `codex`-themed Companion Web UI (secret-key login -> `uf_ck` HttpOnly cookie, Settings strictly `127.0.0.1` loopback-only).

## 4. Rebuild & Verify (Maintainers)

From the repository root:

```bash
node ./scripts/pack-line.mjs --all
node ./scripts/pack-line.mjs --all --check
node ./scripts/verify-cluster.mjs
```

## Verification Scope

- **10/10 real official historical `@openai/codex` binaries** (`0.89.0`, `0.99.0`, `0.107.0`, `0.119.0`, `0.129.0`, `0.139.0`, `0.149.1`, `0.159.3`, `0.169.1`, `0.179.0`) downloaded from npmjs and live-tested inside clean Linux Docker against each slot's unpacked `.tgz` and `config.toml.example`: 10/10 passed `codex mcp list` with zero config warnings and executed live `codex exec` discovering all 25 `unitflow_*` tools and invoking `unitflow_start`.
- macOS / Windows binaries share the same config/launcher contract and are currently marked experimental pending physical-host runs.
