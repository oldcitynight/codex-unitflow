#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Standalone Reproducible Bundle Builder & Freshness Verifier for codex-unitflow
// Resolves unitflow-core, mcp-unitflow, and unitflow-ui from:
//   1. Explicit env vars (UNITFLOW_CORE_DIR / MCP_UNITFLOW_DIR / UNITFLOW_UI_DIR)
//   2. Installed node_modules/{unitflow-core,mcp-unitflow,unitflow-ui}
//   3. Sibling repository checkouts (../UnitFlowCore, ../mcp-unitflow, ../unitflow-ui)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
export const CLIENT_TARGET = "codex"
const RUNTIME_DEPS = Object.freeze(['acorn', 'semver', 'zod'])

const CORE_REQUIRED_REL = Object.freeze(['index.mjs', 'protocol.mjs', 'package.json', 'LICENSE', 'graph', 'engine', 'scripts'])
const CORE_OPTIONAL_REL = Object.freeze(['protocol.d.ts', 'testing'])
const MCP_REQUIRED_REL = Object.freeze(['package.json', 'LICENSE', 'bin', 'src'])
const UI_REQUIRED_REL = Object.freeze(['package.json', 'LICENSE', 'index.mjs', 'tokens', 'core', 'adapters', 'web', 'server'])

const REQUIRED_BUNDLED_FILES = Object.freeze([
  'bin/launch-mcp-unitflow.mjs',
  'vendor/mcp-unitflow/bin/mcp-unitflow-server.mjs',
  'vendor/mcp-unitflow/src/bridge/control-api.mjs',
  'vendor/node_modules/unitflow-core/index.mjs',
  'vendor/node_modules/unitflow-core/engine/view-model-browser.mjs',
  'vendor/node_modules/unitflow-ui/web/assets.mjs',
  'vendor/node_modules/unitflow-ui/web/app.mjs',
  'vendor/node_modules/unitflow-ui/web/styles.css',
  'vendor/node_modules/unitflow-ui/web/index.html',
])

function resolvePackageRoot({ envVar, pkgName, siblingDir }) {
  const candidates = [
    process.env[envVar],
    path.join(repoRoot, 'node_modules', pkgName),
    path.resolve(repoRoot, '..', siblingDir),
    path.resolve(repoRoot, '..', pkgName),
  ].filter(Boolean)
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'package.json'))) {
      return fs.realpathSync(c)
    }
  }
  throw new Error(`Missing dependency ${pkgName}. Checked: ${candidates.join(', ')}`)
}

function resolveSources() {
  const coreSrc = resolvePackageRoot({ envVar: 'UNITFLOW_CORE_DIR', pkgName: 'unitflow-core', siblingDir: 'UnitFlowCore' })
  const mcpSrc = resolvePackageRoot({ envVar: 'MCP_UNITFLOW_DIR', pkgName: 'mcp-unitflow', siblingDir: 'mcp-unitflow' })
  const uiSrc = resolvePackageRoot({ envVar: 'UNITFLOW_UI_DIR', pkgName: 'unitflow-ui', siblingDir: 'unitflow-ui' })
  return { coreSrc, mcpSrc, uiSrc }
}

function resolveRuntimeDepDir(dep, coreSrc) {
  const candidates = [
    path.join(coreSrc, 'node_modules', dep),
    path.join(repoRoot, 'node_modules', dep),
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return fs.realpathSync(c)
  }
  throw new Error(`Missing UnitFlowCore runtime dependency "${dep}". Run npm install in UnitFlowCore first.`)
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildForbiddenHostPathRegex() {
  const parts = ['\\/run\\/media\\/']
  const home = os.homedir()
  if (home && home !== '/' && home !== '/root' && !/^\/(tmp|var|etc)$/i.test(home) && home.length > 3) {
    parts.push(`${escapeRegExp(home)}(?:[\\\\/]|$)`)
  }
  return new RegExp(parts.join('|'), 'i')
}

function copyFiltered(src, dst, stats) {
  const lst = fs.lstatSync(src)
  if (lst.isSymbolicLink()) return
  if (lst.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true })
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === '.DS_Store' || ent.name === '__pycache__') continue
      copyFiltered(path.join(src, ent.name), path.join(dst, ent.name), stats)
    }
    return
  }
  if (lst.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    fs.chmodSync(dst, lst.mode & 0o777)
    stats.copiedFiles += 1
    stats.copiedBytes += lst.size
  }
}

function collectSourceFileMap() {
  const { coreSrc, mcpSrc, uiSrc } = resolveSources()
  const files = new Map()
  function walk(srcRoot, relPrefix) {
    const lst = fs.lstatSync(srcRoot)
    if (lst.isSymbolicLink()) return
    if (lst.isDirectory()) {
      for (const ent of fs.readdirSync(srcRoot, { withFileTypes: true })) {
        if (ent.name === '.git' || ent.name === '.DS_Store' || ent.name === '__pycache__') continue
        walk(path.join(srcRoot, ent.name), path.posix.join(relPrefix, ent.name))
      }
      return
    }
    if (lst.isFile()) files.set(relPrefix, srcRoot)
  }
  for (const rel of [...CORE_REQUIRED_REL, ...CORE_OPTIONAL_REL]) {
    const p = path.join(coreSrc, rel)
    if (fs.existsSync(p)) walk(p, path.posix.join('node_modules/unitflow-core', rel))
  }
  for (const dep of RUNTIME_DEPS) {
    walk(resolveRuntimeDepDir(dep, coreSrc), path.posix.join('node_modules/unitflow-core/node_modules', dep))
  }
  for (const rel of MCP_REQUIRED_REL) {
    const p = path.join(mcpSrc, rel)
    if (fs.existsSync(p)) walk(p, path.posix.join('mcp-unitflow', rel))
  }
  for (const rel of UI_REQUIRED_REL) {
    const p = path.join(uiSrc, rel)
    if (fs.existsSync(p)) walk(p, path.posix.join('node_modules/unitflow-ui', rel))
  }
  return files
}

function collectActualFiles(rootDir) {
  const out = new Map()
  function walk(absDir, relPrefix) {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const abs = path.join(absDir, ent.name)
      const rel = relPrefix ? path.posix.join(relPrefix, ent.name) : ent.name
      const lst = fs.lstatSync(abs)
      if (lst.isSymbolicLink()) throw new Error(`SYMLINK_IN_BUNDLE: ${abs}`)
      if (lst.isDirectory()) walk(abs, rel)
      else if (lst.isFile()) out.set(rel, abs)
    }
  }
  if (fs.existsSync(rootDir)) walk(rootDir, '')
  return out
}

function verifyBundleIntegrity(pluginDir) {
  for (const rel of REQUIRED_BUNDLED_FILES) {
    const abs = path.join(pluginDir, rel)
    if (!fs.existsSync(abs)) throw new Error(`MISSING_REQUIRED_BUNDLE_FILE [${CLIENT_TARGET}]: ${rel}`)
  }
  const forbiddenRe = buildForbiddenHostPathRegex()
  const leakedFiles = []
  let scannedFiles = 0
  function scan(absDir, relPrefix) {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const abs = path.join(absDir, ent.name)
      const rel = relPrefix ? path.posix.join(relPrefix, ent.name) : ent.name
      const lst = fs.lstatSync(abs)
      if (lst.isSymbolicLink()) throw new Error(`SYMLINK_IN_BUNDLE [${CLIENT_TARGET}]: ${rel}`)
      if (lst.isDirectory()) {
        scan(abs, rel)
      } else if (lst.isFile()) {
        scannedFiles += 1
        if (lst.size <= 2 * 1024 * 1024 && /\.(mjs|cjs|js|ts|json|md|toml|yml|yaml|html|css|svg|txt)$/i.test(ent.name)) {
          const content = fs.readFileSync(abs, 'utf8')
          if (forbiddenRe.test(content)) leakedFiles.push(rel)
        }
      }
    }
  }
  scan(pluginDir, '')
  if (leakedFiles.length > 0) {
    throw new Error(`PORTABILITY_GATE_FAILED [${CLIENT_TARGET}]: hardcoded host path found in: ${leakedFiles.join(', ')}`)
  }
  return { scannedFiles, portabilityClean: true }
}

export function buildClientPlugin() {
  const { coreSrc, mcpSrc, uiSrc } = resolveSources()
  const pluginDir = path.join(repoRoot, 'unitflow-mproto')
  const vendorDir = path.join(pluginDir, 'vendor')
  const stagingDir = path.join(pluginDir, `.vendor.staging.${process.pid}`)
  const backupDir = path.join(pluginDir, `.vendor.backup.${process.pid}`)
  const stats = { copiedFiles: 0, copiedBytes: 0 }

  fs.rmSync(stagingDir, { recursive: true, force: true })
  fs.rmSync(backupDir, { recursive: true, force: true })
  fs.mkdirSync(stagingDir, { recursive: true })

  try {
    const coreDst = path.join(stagingDir, 'node_modules', 'unitflow-core')
    for (const rel of [...CORE_REQUIRED_REL, ...CORE_OPTIONAL_REL]) {
      const src = path.join(coreSrc, rel)
      if (fs.existsSync(src)) copyFiltered(src, path.join(coreDst, rel), stats)
    }
    for (const dep of RUNTIME_DEPS) {
      copyFiltered(resolveRuntimeDepDir(dep, coreSrc), path.join(coreDst, 'node_modules', dep), stats)
    }
    const mcpDst = path.join(stagingDir, 'mcp-unitflow')
    for (const rel of MCP_REQUIRED_REL) {
      copyFiltered(path.join(mcpSrc, rel), path.join(mcpDst, rel), stats)
    }
    const uiDst = path.join(stagingDir, 'node_modules', 'unitflow-ui')
    for (const rel of UI_REQUIRED_REL) {
      copyFiltered(path.join(uiSrc, rel), path.join(uiDst, rel), stats)
    }

    const hadOldVendor = fs.existsSync(vendorDir)
    if (hadOldVendor) fs.renameSync(vendorDir, backupDir)
    try {
      fs.renameSync(stagingDir, vendorDir)
      const launcher = path.join(pluginDir, 'bin', 'launch-mcp-unitflow.mjs')
      if (fs.existsSync(launcher)) fs.chmodSync(launcher, 0o755)
      const integrity = verifyBundleIntegrity(pluginDir)
      if (hadOldVendor) fs.rmSync(backupDir, { recursive: true, force: true })
      return { ok: true, mode: 'build', target: CLIENT_TARGET, ...stats, ...integrity }
    } catch (swapErr) {
      fs.rmSync(vendorDir, { recursive: true, force: true })
      if (hadOldVendor && fs.existsSync(backupDir)) fs.renameSync(backupDir, vendorDir)
      throw swapErr
    }
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true })
  }
}

export function checkClientPluginFreshness() {
  const pluginDir = path.join(repoRoot, 'unitflow-mproto')
  const vendorDir = path.join(pluginDir, 'vendor')
  const integrity = verifyBundleIntegrity(pluginDir)
  const expected = collectSourceFileMap()
  const actual = collectActualFiles(vendorDir)
  const missing = []
  const extra = []
  const drifted = []
  for (const [rel, srcAbs] of expected.entries()) {
    const dstAbs = actual.get(rel)
    if (!dstAbs) missing.push(rel)
    else if (sha256File(srcAbs) !== sha256File(dstAbs)) drifted.push(rel)
  }
  for (const rel of actual.keys()) {
    if (!expected.has(rel)) extra.push(rel)
  }
  if (missing.length || extra.length || drifted.length) {
    throw new Error(`BUNDLE_DRIFT_DETECTED [${CLIENT_TARGET}]: missing=${missing.length} extra=${extra.length} drifted=${drifted.length}`)
  }
  return { ok: true, mode: 'check', target: CLIENT_TARGET, verifiedVendorFiles: expected.size, ...integrity }
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  const check = process.argv.includes('--check')
  const res = check ? checkClientPluginFreshness() : buildClientPlugin()
  process.stdout.write(JSON.stringify(res, null, 2) + '\n')
}
