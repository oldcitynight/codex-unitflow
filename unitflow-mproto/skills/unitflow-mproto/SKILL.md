---
name: unitflow-mproto
description: Drive isolated, evidence-verified multi-role UnitFlow M-Proto software engineering workflows in OpenAI Codex CLI and Codex Desktop App through the self-contained unitflow-mproto MCP server, with optional HTTP/HTTPS Web UI console.
---

# UnitFlow M-Proto Workflow Skill (Codex)

This skill drives the self-contained `unitflow-mproto` MCP server from OpenAI Codex CLI or Codex Desktop App. All repository mutations execute inside an OS-confined sandbox (`bwrap-emptyroot-netns` on Linux), test receipts bind cryptographically to exact SHA-256 candidate digests, independent blind-first auditing verifies the diff, and certified changes return to the repository only via controller-only `unitflow_export`.

## 1. Engine Modes

| Mode | When to Use | Role Chain |
| :--- | :--- | :--- |
| **`core-unified`** (`engineMode: "core-unified"`) | Multi-file or long-horizon engineering tasks requiring full `UnitFlowCore` planning, review, routing, supervision, and durable SQLite crash recovery | `preplanning` -> `reviewer` -> `unit_router` -> `executor` -> `result_check` -> `COMPLETE` |
| **`adapter-standalone` + `sparse`** (`engineMode: "adapter-standalone"`, `activationMode: "sparse"`) | Direct bugfixes with clear requirements needing immediate sandboxed execution + independent blind-first audit | `executor` -> `result_check` -> `COMPLETE` |

## 2. Execution Playbook

1. **Start or Recover (`unitflow_start`)**:
   - Pass `workflowId`, `sourceRepoDir`, `objective`, `immutableRequirements`, `engineMode` (`"core-unified"` or `"adapter-standalone"`), and `defaultLeaseTtlMs: 900000` for long tasks.
   - Pass `roMountDeps: ["node_modules"]` or `[".venv"]` when large read-only dependencies exist so they are mounted read-only without copying.
   - To resume an interrupted run, call `unitflow_start` with the exact same `workflowId` and `sourceRepoDir`.
2. **Claim Roles (`unitflow_next` -> `unitflow_claim`)**:
   - Claim each offered role using a distinct `entityId` (e.g., `codex_planner`, `codex_reviewer`, `codex_router`, `codex_executor`, `codex_auditor`).
   - Pass the returned `leaseId` and `generation` to every sandbox tool and `unitflow_role_submit`, calling `unitflow_renew` before TTL expiry.
3. **Execute & Verify Inside Sandbox**:
   - Use ONLY `unitflow_read`, `unitflow_grep`, `unitflow_glob`, `unitflow_edit`, `unitflow_write`, `unitflow_apply_patch`, `unitflow_bash`, and `unitflow_probe`.
   - Always run the real repository test suite via `unitflow_bash` AFTER your final edit so the server records fresh receipts bound to the final `candidateDigest`.
   - Cite only real `callId`s returned by `unitflow_bash` / `unitflow_probe`.
4. **Independent Blind-First Audit (`result_check`)**:
   - Claim `result_check` under a distinct `entityId` (ideally a dedicated read-only subagent using `agents/unitflow-auditor.md`).
   - Inspect `unitflow_workspace_diff` and run `unitflow_probe` on the immutable snapshot before submitting `ACCEPT` or `RETURN`.
5. **Certified Export & Cleanup**:
   - Once `unitflow_status` reports `phase: "COMPLETE"` and `terminalGate.canDeliver === true`, call `unitflow_export` with `{ workflowId, callerRole: "controller" }`.
   - Optionally call `unitflow_cleanup` (`retainAuditTrail: true`) to prune completed terminal sandboxes safely.

## 3. Optional Unified HTTP/HTTPS Web UI Companion

Because Codex CLI / Codex App do not expose custom embedded canvas widgets, this plugin optionally serves the unified `unitflow-ui` Web Console (`codex` theme) on HTTP or HTTPS:

- Enable via `UNITFLOW_MPROTO_CONTROL_PORT=8787` (or pass `--web-ui` to `bin/launch-mcp-unitflow.mjs`) and `UNITFLOW_MPROTO_UI_SECRET=<your-secret>` (if unset, an ephemeral random secret is printed to `stderr`).
- Open `http://127.0.0.1:8787/` (or `https://...` with `UNITFLOW_MPROTO_TLS_CERT` + `UNITFLOW_MPROTO_TLS_KEY`), sign in with your secret key to cache an `HttpOnly; SameSite=Strict` `uf_ck` session cookie.
- **Security boundary**: The Settings page and configuration mutations are strictly limited to direct `127.0.0.1` / `::1` loopback connections; any non-loopback or reverse-proxied address operates strictly as a read-only viewer.
