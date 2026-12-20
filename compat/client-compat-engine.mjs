// SPDX-License-Identifier: GPL-3.0-only
// Zero-dependency Long-Span 10-Interval Client Compatibility Engine for UnitFlow Level-2 Client Adapters
// Supports:
//   - SemVer intervals (Antigravity 1.0..1.6, OpenAI Codex 0.80..0.180)
//   - CalVer-26 + Classic intervals (ChatGPT Desktop classic / <26.100 .. 26.12xx)
//   - Deterministic slot-adapted manifest/config generation & validation

export const COMPAT_FILENAMES = Object.freeze({
  antigravity: 'ANTIGRAVITY-COMPATIBILITY.json',
  codex: 'CODEX-COMPATIBILITY.json',
  'chatgpt-desktop': 'CHATGPT-DESKTOP-COMPATIBILITY.json',
})

export const ARCHIVE_BASES = Object.freeze({
  antigravity: 'unitflow-mproto-antigravity',
  codex: 'unitflow-mproto-codex',
  'chatgpt-desktop': 'unitflow-mproto-chatgpt-desktop',
})

export function parseSemver(raw) {
  const s = String(raw ?? '').trim().replace(/^v/i, '')
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || null,
    raw: s,
  }
}

export function compareSemverCore(a, b) {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  return a.patch - b.patch
}

export function satisfiesSemverRange(versionRaw, rangeExpr) {
  const v = parseSemver(versionRaw)
  if (!v) return false
  const branches = String(rangeExpr ?? '').split('||').map(s => s.trim()).filter(Boolean)
  for (const branch of branches) {
    const tokens = branch.split(/\s+/).filter(Boolean)
    let matchedAll = tokens.length > 0
    for (const tok of tokens) {
      const m = tok.match(/^(>=|<=|>|<|=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/)
      if (!m) {
        matchedAll = false
        break
      }
      const op = m[1] || '='
      const bound = parseSemver(m[2])
      if (!bound) {
        matchedAll = false
        break
      }
      const cmp = compareSemverCore(v, bound)
      if (op === '>=' && !(cmp >= 0)) matchedAll = false
      else if (op === '<=' && !(cmp <= 0)) matchedAll = false
      else if (op === '>' && !(cmp > 0)) matchedAll = false
      else if (op === '<' && !(cmp < 0)) matchedAll = false
      else if (op === '=' && !(cmp === 0)) matchedAll = false
      if (!matchedAll) break
    }
    if (matchedAll) return true
  }
  return false
}

/**
 * Normalize ChatGPT Desktop CalVer strings into a comparable YYMMDD integer:
 *   - "classic" / "chatgpt-classic" -> 0
 *   - "26.1215.41732" -> 261215
 *   - "26.707.91948"  -> 260707
 *   - "26.814"        -> 260814
 *   - "26.1200.0"     -> 261200
 *   - "25.1201.0"     -> 251201
 */
export function parseCalver26(raw) {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'classic' || s === 'chatgpt-classic') return 0
  const m = s.match(/^(\d{2})\.(\d{1,4})(?:\.\d+)?$/)
  if (!m) return null
  const yy = Number(m[1])
  const mmdd = Number(m[2])
  if (Number.isNaN(yy) || Number.isNaN(mmdd) || mmdd < 0 || mmdd > 1299) return null
  return yy * 10000 + mmdd
}

export function matchesClientLine(line, versionRaw) {
  if (!line || typeof line !== 'object') return false
  if (line.versionScheme === 'calver-26') {
    const val = parseCalver26(versionRaw)
    if (val === null) return false
    return val >= line.minCalver && val <= line.maxCalver
  }
  return satisfiesSemverRange(versionRaw, line.range)
}

export function resolveClientLine(lines, versionRaw, expectedSlot = undefined) {
  const matched = lines.find(line => matchesClientLine(line, versionRaw))
  if (!matched || (expectedSlot !== undefined && matched.slot !== expectedSlot)) {
    throw Object.assign(
      new Error(`CLIENT_RELEASE_OUTSIDE_SLOT: ${String(versionRaw)}${expectedSlot !== undefined ? ` (expected slot ${expectedSlot})` : ''}`),
      { code: 'CLIENT_RELEASE_OUTSIDE_SLOT', version: String(versionRaw), expectedSlot },
    )
  }
  return { ...matched, resolvedVersion: String(versionRaw) }
}

export function validateLineTable(lines, targetName) {
  if (!Array.isArray(lines) || lines.length !== 10) {
    throw new Error(`INVALID_LINE_TABLE [${targetName}]: expected exactly 10 slots, got ${Array.isArray(lines) ? lines.length : typeof lines}`)
  }
  const seenSlots = new Set()
  const seenLineIds = new Set()
  const seenPkgVers = new Set()
  for (let i = 0; i < 10; i++) {
    const row = lines[i]
    if (row.slot !== i) {
      throw new Error(`INVALID_LINE_TABLE [${targetName}]: slot index mismatch at ${i} (got ${row.slot})`)
    }
    if (seenSlots.has(row.slot) || seenLineIds.has(row.lineId) || seenPkgVers.has(row.packageVersion)) {
      throw new Error(`INVALID_LINE_TABLE [${targetName}]: duplicate slot/lineId/packageVersion at slot ${i}`)
    }
    seenSlots.add(row.slot)
    seenLineIds.add(row.lineId)
    seenPkgVers.add(row.packageVersion)
    const verMatch = /^(\d+\.\d+\.\d+)-(rc|release)([1-9]\d*)([0-9])$/.exec(String(row.packageVersion ?? ''))
    if (!verMatch || Number(verMatch[4]) !== row.slot) {
      throw new Error(`INVALID_LINE_TABLE [${targetName}]: slot ${i} packageVersion "${row.packageVersion}" must match <MAJOR.MINOR.PATCH>-(rc|release)<rev><slot> ending in slot ${i}`)
    }
    if (!matchesClientLine(row, row.verified)) {
      throw new Error(`INVALID_LINE_TABLE [${targetName}]: slot ${i} verified anchor "${row.verified}" does not match its own range "${row.range}"`)
    }
    if (!matchesClientLine(row, row.minimum)) {
      throw new Error(`INVALID_LINE_TABLE [${targetName}]: slot ${i} minimum "${row.minimum}" does not match its own range "${row.range}"`)
    }
    // Verify non-overlapping ranges: verified anchor of slot i must NOT match any other slot j !== i!
    for (const other of lines) {
      if (other.slot !== row.slot && matchesClientLine(other, row.verified)) {
        throw new Error(`OVERLAPPING_LINE_TABLE [${targetName}]: slot ${row.slot} anchor "${row.verified}" also matches slot ${other.slot} ("${other.range}")`)
      }
    }
  }
  return true
}

function buildCodexConfigToml(line) {
  const f = line.features || {}
  const linesOut = [
    `# Drop-in snippet for ~/.codex/config.toml (OpenAI Codex ${line.range}, slot ${line.slot} / ${line.lineId})`,
    '# Replace <PLUGIN_DIR> with the absolute path where you unpacked this slot package.',
    '#',
    '# Default mode: pure stdio MCP (zero network ports opened).',
  ]
  if (f.optionalStartupGraceMs) {
    linesOut.push('mcp_optional_startup_grace_ms = 1500')
    linesOut.push('')
  }
  linesOut.push('[mcp_servers.unitflow_mproto]')
  linesOut.push('command = "node"')
  linesOut.push('args = ["<PLUGIN_DIR>/bin/launch-mcp-unitflow.mjs"]')
  if (f.startupTimeoutSec) {
    linesOut.push('startup_timeout_sec = 30')
  }
  if (f.toolTimeoutSec) {
    linesOut.push('tool_timeout_sec = 300')
  }
  linesOut.push('')
  linesOut.push('[mcp_servers.unitflow_mproto.env]')
  linesOut.push('UNITFLOW_MPROTO_UI_THEME = "codex"')
  linesOut.push(`UNITFLOW_MPROTO_CLIENT_SLOT = "${line.slot}"`)
  linesOut.push(`UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT = "${line.defaultMcpProtocol}"`)
  if (line.legacyTextOnly) {
    linesOut.push('UNITFLOW_MPROTO_LEGACY_TEXT_ONLY = "1"')
  }
  linesOut.push('# Optional: enable the unified HTTP/HTTPS Web UI companion console on 127.0.0.1:8787')
  linesOut.push('# (secret-key login -> HttpOnly `uf_ck` cookie cache; Settings strictly 127.0.0.1 loopback-only!)')
  linesOut.push('# UNITFLOW_MPROTO_CONTROL_PORT = "8787"')
  linesOut.push('# UNITFLOW_MPROTO_WEB_UI = "1"')
  linesOut.push('# UNITFLOW_MPROTO_UI_SECRET = "replace-with-strong-secret-key"')
  return linesOut.join('\n') + '\n'
}

function buildChatGptConfigToml(line) {
  const f = line.features || {}
  const linesOut = [
    `# Drop-in snippet for ~/.codex/config.toml used by ChatGPT Desktop (${line.range}, slot ${line.slot} / ${line.lineId})`,
    '# Replace <PLUGIN_DIR> with the absolute path where you unpacked this slot package.',
    '',
  ]
  if (f.codeModeHostExec) {
    linesOut.push('mcp_optional_startup_grace_ms = 1500')
    linesOut.push('')
  }
  linesOut.push('[mcp_servers.unitflow_mproto]')
  linesOut.push('command = "node"')
  linesOut.push('args = ["<PLUGIN_DIR>/bin/launch-mcp-unitflow.mjs"]')
  if (line.slot <= 5) {
    linesOut.push('startup_timeout_sec = 30')
    linesOut.push('tool_timeout_sec = 300')
  }
  linesOut.push('')
  linesOut.push('[mcp_servers.unitflow_mproto.env]')
  linesOut.push('UNITFLOW_MPROTO_UI_THEME = "chatgpt"')
  linesOut.push(`UNITFLOW_MPROTO_CLIENT_SLOT = "${line.slot}"`)
  linesOut.push(`UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT = "${line.defaultMcpProtocol}"`)
  if (line.legacyTextOnly) {
    linesOut.push('UNITFLOW_MPROTO_LEGACY_TEXT_ONLY = "1"')
  }
  linesOut.push('# Optional: enable the unified HTTP/HTTPS Web UI companion console (auto-falls back on multi-worker EADDRINUSE)')
  linesOut.push('# UNITFLOW_MPROTO_WEB_UI = "1"')
  linesOut.push('# UNITFLOW_MPROTO_CONTROL_PORT = "8787"')
  linesOut.push('# UNITFLOW_MPROTO_UI_SECRET = "replace-with-strong-secret-key"')
  return linesOut.join('\n') + '\n'
}

/**
 * Build deterministic per-slot manifest overrides and file pruning rules for a given client target & slot line.
 * Returns { writeFiles: Record<relPath, string>, removeFiles: string[], compatReceipt: object }.
 */
export function buildSlotArtifactPlan(target, line) {
  const compatFilename = COMPAT_FILENAMES[target]
  if (!compatFilename) {
    throw new Error(`Unknown client adapter target: ${target}`)
  }

  const launcherEnvDefaults = {
    UNITFLOW_MPROTO_UI_THEME: target === 'chatgpt-desktop' ? 'chatgpt' : target,
    UNITFLOW_MPROTO_CLIENT_TARGET: target,
    UNITFLOW_MPROTO_CLIENT_SLOT: String(line.slot),
    UNITFLOW_MPROTO_CLIENT_LINE: line.lineId,
    UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT: line.defaultMcpProtocol,
    ...(line.legacyTextOnly ? { UNITFLOW_MPROTO_LEGACY_TEXT_ONLY: '1' } : {}),
  }

  const compatReceipt = {
    schema: 1,
    target,
    packageName: ARCHIVE_BASES[target],
    packageVersion: line.packageVersion,
    slot: line.slot,
    lineId: line.lineId,
    versionScheme: line.versionScheme,
    range: line.range,
    minimum: line.minimum,
    verified: line.verified,
    ...(line.minCalver !== undefined ? { minCalver: line.minCalver, maxCalver: line.maxCalver } : {}),
    era: line.era,
    mcpProtocolVersions: line.mcpProtocolVersions,
    defaultMcpProtocol: line.defaultMcpProtocol,
    legacyTextOnly: Boolean(line.legacyTextOnly),
    features: line.features,
    launcherEnvDefaults,
    platforms: line.platforms,
    notes: line.notes,
  }

  const writeFiles = {}
  const removeFiles = []

  if (target === 'antigravity') {
    const f = line.features || {}
    const pluginManifest = {
      name: 'unitflow-mproto',
      displayName: 'UnitFlow M-Proto',
      version: line.packageVersion,
      description: `Self-contained UnitFlow M-Proto adapter for Antigravity ${line.range} (slot ${line.slot}, era ${line.era}) with OS-confined MCP sandboxes, monotonic lease fencing, blind-first auditing, and certified export.`,
      logo: 'assets/logo.svg',
      ...(f.configureMcpUi ? { author: { name: 'UnitFlow Maintainers', url: 'https://github.com/oldcitynight/codex-unitflow' } } : {}),
      suggestedPrompts: [
        'Start a core-unified UnitFlow M-Proto workflow on this repository to plan, implement, independently audit, and export a verified fix',
        'Recover an interrupted UnitFlow M-Proto workflow by workflowId, inspect its status and available roles, and resume safely',
        'Clean up old terminal UnitFlow sandboxes safely using unitflow_cleanup while retaining audit trails',
      ],
    }
    writeFiles['plugin.json'] = JSON.stringify(pluginManifest, null, 2) + '\n'
    // Keep inline Node bootstrap in mcp_config.json across ALL slots so pre-PLUGIN_ROOT (slots 5-9)
    // AND modern Antigravity (slots 0-4) both resolve bin/launch-mcp-unitflow.mjs without ${PLUGIN_ROOT} warnings,
    // while passing slot-specific env defaults!
    const mcpConfig = {
      mcpServers: {
        [line.mcpServerKey || 'uf']: {
          command: 'node',
          args: [
            '-e',
            "const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {pathToFileURL}=require('node:url');const home=process.env.USERPROFILE||process.env.HOME||os.homedir();const candidates=[process.env.UNITFLOW_MPROTO_PLUGIN_ROOT,process.env.ANTIGRAVITY_PLUGIN_ROOT,process.env.PLUGIN_ROOT,path.join(process.cwd(),'.agents','plugins','unitflow-mproto'),path.join(process.cwd(),'_agents','plugins','unitflow-mproto'),path.join(home,'.gemini','config','plugins','unitflow-mproto'),path.join(home,'.gemini','antigravity-cli','plugins','unitflow-mproto')].filter(Boolean);const root=candidates.find(c=>fs.existsSync(path.join(c,'bin','launch-mcp-unitflow.mjs')));if(!root){console.error('[unitflow-mproto] Launcher not found. Checked: '+candidates.join('; '));process.exit(1);}import(pathToFileURL(path.join(root,'bin','launch-mcp-unitflow.mjs')).href).catch(err=>{console.error(err);process.exit(1);});",
          ],
          env: {
            UNITFLOW_MPROTO_UI_THEME: 'antigravity',
            UNITFLOW_MPROTO_CLIENT_SLOT: String(line.slot),
            UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT: line.defaultMcpProtocol,
            ...(line.legacyTextOnly ? { UNITFLOW_MPROTO_LEGACY_TEXT_ONLY: '1' } : {}),
          },
        },
      },
    }
    writeFiles['mcp_config.json'] = JSON.stringify(mcpConfig, null, 2) + '\n'
  } else if (target === 'codex') {
    const f = line.features || {}
    writeFiles['config.toml.example'] = buildCodexConfigToml(line)
    if (f.dotMcpJson) {
      writeFiles['.mcp.json'] = JSON.stringify({
        mcpServers: {
          uf: {
            command: 'node',
            args: ['${PLUGIN_ROOT}/bin/launch-mcp-unitflow.mjs'],
            env: {
              UNITFLOW_MPROTO_UI_THEME: 'codex',
              UNITFLOW_MPROTO_CLIENT_SLOT: String(line.slot),
              UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT: line.defaultMcpProtocol,
              ...(line.legacyTextOnly ? { UNITFLOW_MPROTO_LEGACY_TEXT_ONLY: '1' } : {}),
            },
          },
        },
      }, null, 2) + '\n'
    } else {
      removeFiles.push('.mcp.json')
    }
    if (f.codexPluginDir) {
      writeFiles['.codex-plugin/plugin.json'] = JSON.stringify({
        name: 'unitflow-mproto',
        version: line.packageVersion,
        description: `Self-contained UnitFlow M-Proto plugin for OpenAI Codex ${line.range} (slot ${line.slot}, era ${line.era}).`,
        author: { name: 'UnitFlow Maintainers' },
        license: 'GPL-3.0-only',
        keywords: ['unitflow', 'mcp', 'sandbox', 'bwrap', 'workflow', 'audit', 'codex'],
        skills: './skills/',
        mcpServers: './.mcp.json',
        interface: {
          displayName: 'UnitFlow M-Proto',
          shortDescription: `Isolated multi-role engineering workflows for Codex ${line.range}.`,
          longDescription: 'Runs repository mutations inside OS-confined sandboxes (bwrap-emptyroot-netns), enforces monotonic lease fencing and independent blind-first auditing, exports certified diffs, and provides an optional secret-key + HttpOnly cookie Web UI backend (Settings strictly 127.0.0.1 loopback-only).',
          developerName: 'UnitFlow Maintainers',
          category: 'Developer Tools',
          capabilities: ['Interactive', 'Read', 'Write'],
          logo: './assets/logo.svg',
          defaultPrompt: [
            'Start a core-unified UnitFlow M-Proto workflow on this repository to plan, implement, independently audit, and export a verified change',
            'Recover an interrupted UnitFlow M-Proto workflow by workflowId and resume from its pending role offer',
            'Clean up completed terminal sandboxes safely using unitflow_cleanup while keeping audit trails',
          ],
        },
      }, null, 2) + '\n'
    } else {
      removeFiles.push('.codex-plugin/plugin.json', 'marketplace.example.json')
    }
    if (f.portableRootPluginJson) {
      writeFiles['plugin.json'] = JSON.stringify({
        name: 'unitflow-mproto',
        displayName: 'UnitFlow M-Proto (Codex)',
        version: line.packageVersion,
        description: `Self-contained Level-2 UnitFlow M-Proto plugin for OpenAI Codex ${line.range} (slot ${line.slot}).`,
        license: 'GPL-3.0-only',
        logo: 'assets/logo.svg',
        mcpServers: './.mcp.json',
        skills: './skills/',
        rules: './AGENTS.md',
      }, null, 2) + '\n'
    } else {
      removeFiles.push('plugin.json')
    }
  } else if (target === 'chatgpt-desktop') {
    const f = line.features || {}
    const isRemotePrimary = line.primaryTransport === 'streamable-http'
    const mcpBlock = isRemotePrimary
      ? {
          transport: 'streamable-http',
          url: 'https://<your-host>:8787/mcp',
          headers: { Authorization: 'Bearer <CAPABILITY_TOKEN>' },
        }
      : {
          transport: 'stdio',
          command: 'node',
          args: ['${PLUGIN_ROOT}/bin/launch-mcp-unitflow.mjs'],
          env: {
            UNITFLOW_MPROTO_UI_THEME: 'chatgpt',
            UNITFLOW_MPROTO_CLIENT_SLOT: String(line.slot),
            UNITFLOW_MPROTO_MCP_PROTOCOL_DEFAULT: line.defaultMcpProtocol,
            ...(line.legacyTextOnly ? { UNITFLOW_MPROTO_LEGACY_TEXT_ONLY: '1' } : {}),
          },
        }
    writeFiles['plugin.json'] = JSON.stringify({
      schema_version: '1.0',
      id: 'unitflow-mproto',
      name: 'unitflow-mproto',
      display_name: 'UnitFlow M-Proto',
      version: line.packageVersion,
      license: 'GPL-3.0-only',
      description: `Self-contained Level-2 UnitFlow M-Proto plugin for ChatGPT Desktop ${line.range} (slot ${line.slot}, era ${line.era}).`,
      platforms: ['desktop'],
      logo: 'assets/logo.svg',
      capabilities: {
        mcp: true,
        local_stdio: Boolean(f.localStdioMcp),
        remote_streamable_http: Boolean(f.remoteStreamableHttpMcp),
        web_ui_companion: true,
        os_sandbox: true,
      },
      extensions: {
        'com.openai': {
          mcp: mcpBlock,
          instructions: '${PLUGIN_ROOT}/instructions/SYSTEM_INSTRUCTIONS.md',
          skills: ['${PLUGIN_ROOT}/skills/unitflow-mproto/SKILL.md'],
          agents: ['${PLUGIN_ROOT}/agents/unitflow-auditor.md'],
          companion_web_ui: {
            optional: true,
            default_theme: 'chatgpt',
            auth: 'secret-key-and-httponly-cookie',
            settings_loopback_only: true,
          },
        },
      },
    }, null, 2) + '\n'
    writeFiles['mcp.json'] = JSON.stringify({
      mcpServers: {
        'unitflow-mproto': mcpBlock,
      },
    }, null, 2) + '\n'
    if (f.codexConfigToml) {
      writeFiles['config.toml.example'] = buildChatGptConfigToml(line)
    } else {
      removeFiles.push('config.toml.example')
    }
  }

  writeFiles[compatFilename] = JSON.stringify(compatReceipt, null, 2) + '\n'
  return { writeFiles, removeFiles, compatReceipt, compatFilename }
}
