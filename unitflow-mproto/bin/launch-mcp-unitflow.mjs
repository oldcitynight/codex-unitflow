#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Self-contained Stdio / Optional HTTP(S) Web UI Companion launcher for the Codex UnitFlow M-Proto plugin.
// Resolves slot compatibility metadata (`CODEX-COMPATIBILITY.json`) + bundled vendor runtime with
// ZERO hardcoded host paths and ZERO stray output to stdout (keeping MCP JSON-RPC 2.0 framing spotless).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const pluginRoot = path.resolve(__dirname, '..')

let compatReceipt = null
const compatPath = path.join(pluginRoot, 'CODEX-COMPATIBILITY.json')
if (fs.existsSync(compatPath)) {
  try {
    compatReceipt = JSON.parse(fs.readFileSync(compatPath, 'utf8'))
  } catch (err) {
    process.stderr.write(`[unitflow-mproto-codex] Failed to parse ${compatPath}: ${err?.message || err}\n`)
    process.exit(1)
  }
}

if (compatReceipt?.launcherEnvDefaults && typeof compatReceipt.launcherEnvDefaults === 'object') {
  for (const [key, value] of Object.entries(compatReceipt.launcherEnvDefaults)) {
    if (process.env[key] === undefined && value !== undefined && value !== null) {
      process.env[key] = String(value)
    }
  }
}

let printCompatOnly = false
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--print-compat') {
    printCompatOnly = true
  } else if (arg === '--web-ui') {
    process.env.UNITFLOW_MPROTO_WEB_UI = '1'
    if (!process.env.UNITFLOW_MPROTO_CONTROL_PORT) {
      process.env.UNITFLOW_MPROTO_CONTROL_PORT = '8787'
    }
  } else if (arg === '--port' && argv[i + 1]) {
    process.env.UNITFLOW_MPROTO_CONTROL_PORT = argv[++i]
  } else if (arg.startsWith('--port=')) {
    process.env.UNITFLOW_MPROTO_CONTROL_PORT = arg.slice('--port='.length)
  } else if (arg === '--host' && argv[i + 1]) {
    process.env.UNITFLOW_MPROTO_CONTROL_HOST = argv[++i]
  } else if (arg.startsWith('--host=')) {
    process.env.UNITFLOW_MPROTO_CONTROL_HOST = arg.slice('--host='.length)
  } else if (arg === '--theme' && argv[i + 1]) {
    process.env.UNITFLOW_MPROTO_UI_THEME = argv[++i]
  } else if (arg.startsWith('--theme=')) {
    process.env.UNITFLOW_MPROTO_UI_THEME = arg.slice('--theme='.length)
  }
}

if (!process.env.UNITFLOW_MPROTO_UI_THEME) {
  process.env.UNITFLOW_MPROTO_UI_THEME = 'codex'
}

const candidateServerPaths = [
  process.env.UNITFLOW_MPROTO_SERVER_BIN,
  process.env.UNITFLOW_MAINLINE_ROOT
    ? path.join(process.env.UNITFLOW_MAINLINE_ROOT, 'mcp-unitflow', 'bin', 'mcp-unitflow-server.mjs')
    : null,
  path.resolve(__dirname, '../vendor/mcp-unitflow/bin/mcp-unitflow-server.mjs'),
  path.resolve(__dirname, '../../../../mcp-unitflow/bin/mcp-unitflow-server.mjs'),
].filter(Boolean)

const serverBin = candidateServerPaths.find(p => fs.existsSync(p))
if (!serverBin) {
  process.stderr.write(
    `[unitflow-mproto-codex] Unable to locate mcp-unitflow-server.mjs. Run scripts/build-client-plugins.mjs or set UNITFLOW_MPROTO_SERVER_BIN. Checked:\n- ${candidateServerPaths.join('\n- ')}\n`,
  )
  process.exit(1)
}

if (printCompatOnly) {
  process.stdout.write(JSON.stringify({
    ok: true,
    target: 'codex',
    slot: compatReceipt?.slot ?? null,
    lineId: compatReceipt?.lineId ?? null,
    packageVersion: compatReceipt?.packageVersion ?? null,
    range: compatReceipt?.range ?? null,
    verified: compatReceipt?.verified ?? null,
    era: compatReceipt?.era ?? null,
    defaultMcpProtocol: process.env.UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT ?? '2024-11-05',
    legacyTextOnly: process.env.UNITFLOW_MPROTO_LEGACY_TEXT_ONLY === '1',
    uiTheme: process.env.UNITFLOW_MPROTO_UI_THEME,
    bundledRuntimeResolved: serverBin.includes(`${path.sep}vendor${path.sep}`),
  }, null, 2) + '\n')
  process.exit(0)
}

if (!process.env.UNITFLOW_MPROTO_SANDBOX_DIR) {
  process.env.UNITFLOW_MPROTO_SANDBOX_DIR = path.join(os.homedir(), '.cache', 'unitflow-mproto-sandboxes')
}
fs.mkdirSync(process.env.UNITFLOW_MPROTO_SANDBOX_DIR, { recursive: true })

if (process.platform === 'linux') {
  if (process.env.UNITFLOW_MPROTO_REQUIRE_OS_SANDBOX === undefined) {
    process.env.UNITFLOW_MPROTO_REQUIRE_OS_SANDBOX = '1'
  }
  if (process.env.UNITFLOW_MPROTO_STRICT_FILE_OPS === undefined) {
    process.env.UNITFLOW_MPROTO_STRICT_FILE_OPS = '1'
  }
}

await import(pathToFileURL(serverBin).href)
