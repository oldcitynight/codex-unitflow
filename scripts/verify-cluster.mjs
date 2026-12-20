#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Standalone 10-Slot Cluster Live Stdio MCP & Boundary Verifier for codex-unitflow

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import * as shims from '../compat/shims.mjs'
import { ARCHIVE_BASES, COMPAT_FILENAMES } from '../compat/client-compat-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const TARGET = "codex"

function extractTarGz(tgzPath, destDir) {
  const tar = gunzipSync(fs.readFileSync(tgzPath))
  let offset = 0
  let paxPath = null
  const realDest = path.resolve(destDir)
  while (offset + 512 <= tar.byteLength) {
    const hdr = tar.subarray(offset, offset + 512)
    offset += 512
    if (hdr.every(b => b === 0)) break
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const rawPrefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const mode = parseInt(hdr.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim() || '644', 8)
    const size = parseInt(hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8)
    const typeflag = String.fromCharCode(hdr[156] || 48)
    const data = tar.subarray(offset, offset + size)
    offset += Math.ceil(size / 512) * 512
    if (typeflag === 'x') {
      const text = data.toString('utf8')
      let pos = 0
      while (pos < text.length) {
        const sp = text.indexOf(' ', pos)
        if (sp < 0) break
        const recLen = Number(text.slice(pos, sp))
        if (!Number.isFinite(recLen) || recLen <= 0) break
        const rec = text.slice(sp + 1, pos + recLen).replace(/\n$/, '')
        if (rec.startsWith('path=')) paxPath = rec.slice('path='.length)
        pos += recLen
      }
      continue
    }
    const entryPath = (paxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName)).replace(/^\.?\//, '')
    paxPath = null
    if (!entryPath || entryPath.split('/').includes('..') || path.isAbsolute(entryPath)) {
      throw new Error(`UNSAFE_TAR_ENTRY: ${entryPath}`)
    }
    const targetPath = path.resolve(realDest, entryPath)
    if (targetPath !== realDest && !targetPath.startsWith(realDest + path.sep)) {
      throw new Error(`TAR_PATH_ESCAPE: ${entryPath}`)
    }
    if (typeflag === '5' || entryPath.endsWith('/')) {
      fs.mkdirSync(targetPath, { recursive: true })
    } else if (typeflag === '0' || typeflag === '\0') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      fs.writeFileSync(targetPath, data)
      if (process.platform !== 'win32') fs.chmodSync(targetPath, mode & 0o777)
    }
  }
}

function hasBinary(cmd) {
  try { execFileSync(cmd, ['--version'], { stdio: 'pipe', timeout: 5000 }); return true } catch { return false }
}

async function runLiveStdioMcp(line, pkgDir, stateDir) {
  const child = spawn(process.execPath, [path.join(pkgDir, 'bin', 'launch-mcp-unitflow.mjs')], {
    cwd: pkgDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, UNITFLOW_MPROTO_STATE_DIR: stateDir, UNITFLOW_MPROTO_MODE: 'stdio' },
  })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d.toString() })
  const pending = new Map()
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', raw => {
    const t = raw.trim()
    if (!t) return
    let m; try { m = JSON.parse(t) } catch { return }
    if (m.id !== undefined && pending.has(m.id)) { const fn = pending.get(m.id); pending.delete(m.id); fn(m) }
  })
  const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timeout [${TARGET} slot ${line.slot}] ${method}: ${stderr}`)) }, 15000)
    pending.set(id, msg => { clearTimeout(timer); resolve(msg) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  try {
    const fb = await rpc('fb', 'initialize', { protocolVersion: '1999-01-01', clientInfo: { name: TARGET, version: line.verified } })
    assert.equal(fb.result.protocolVersion, line.defaultMcpProtocol)
    for (const p of line.mcpProtocolVersions) {
      const ok = await rpc(`p-${p}`, 'initialize', { protocolVersion: p, clientInfo: { name: TARGET, version: line.verified } })
      assert.equal(ok.result.protocolVersion, p)
    }
    const tools = await rpc('tools', 'tools/list', {})
    assert.equal(tools.result.tools.length, 25)
    const cfg = await rpc('cfg', 'tools/call', { name: 'unitflow_config_get', arguments: {} })
    assert.equal(cfg.result.isError, false)
    const parsed = JSON.parse(cfg.result.content[0].text)
    assert.equal(typeof parsed.version, 'number')
    assert.equal('structuredContent' in cfg.result, !line.legacyTextOnly)
    return { slot: line.slot, lineId: line.lineId, fallbackProtocol: fb.result.protocolVersion, tools: 25, legacyTextOnly: Boolean(line.legacyTextOnly) }
  } finally {
    rl.close(); child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      await new Promise(r => child.once('exit', r))
    }
  }
}

async function main() {
  shims.validateLines()
  const cli = process.argv.slice(2)
  let baseVersion = null, channel = null, rev = null
  for (let i = 0; i < cli.length; i++) {
    if (cli[i] === '--base-version' && cli[i + 1]) baseVersion = cli[++i]
    else if (cli[i] === '--channel' && cli[i + 1]) channel = cli[++i]
    else if (cli[i] === '--rev' && cli[i + 1]) rev = Number(cli[++i])
  }
  const lines = shims.listLines().map(row => {
    if (!baseVersion && !channel && (rev === null || rev === undefined)) return row
    const m = /^(\d+\.\d+\.\d+)-(rc|release)([1-9]\d*)([0-9])$/.exec(String(row.packageVersion ?? ''))
    const b = baseVersion ?? (m ? m[1] : '0.1.0')
    const c = channel ?? (m ? m[2] : 'rc')
    const r = rev ?? (m ? Number(m[3]) : 1)
    return { ...row, packageVersion: `${b}-${c}${r}${row.slot}` }
  })
  assert.equal(lines.length, 10)
  for (const line of lines) {
    assert.equal(shims.compatibility(line.verified).slot, line.slot)
    assert.equal(shims.compatibility(line.minimum).slot, line.slot)
    assert.throws(() => shims.compatibility(line.verified, (line.slot + 1) % 10), /CLIENT_RELEASE_OUTSIDE_SLOT/)
  }
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `uf-verify-${TARGET}-`))
  const distDir = path.join(repoRoot, 'dist', 'lines')
  const agyAvailable = TARGET === 'antigravity' && hasBinary('agy')
  try {
    const items = []
    for (const line of lines) {
      const tgzPath = path.join(distDir, `${ARCHIVE_BASES[TARGET]}-${line.packageVersion}.tgz`)
      assert.ok(fs.existsSync(tgzPath), `Missing ${tgzPath}`)
      const u = path.join(tmpRoot, `slot-${line.slot}`)
      fs.mkdirSync(u, { recursive: true })
      extractTarGz(tgzPath, u)
      const pkgDir = path.join(u, 'package')
      const compat = JSON.parse(fs.readFileSync(path.join(pkgDir, COMPAT_FILENAMES[TARGET]), 'utf8'))
      assert.equal(compat.slot, line.slot)
      items.push({ line, pkgDir, stateDir: path.join(u, 'state') })
    }
    const results = []
    for (let i = 0; i < items.length; i += 5) {
      results.push(...await Promise.all(items.slice(i, i + 5).map(x => runLiveStdioMcp(x.line, x.pkgDir, x.stateDir))))
    }
    let agyValidated = 0
    if (agyAvailable) {
      for (const item of items) {
        execFileSync('agy', ['plugin', 'validate', item.pkgDir], { stdio: 'pipe', timeout: 15000 })
        agyValidated++
      }
    }
    console.log(JSON.stringify({ ok: true, target: TARGET, slotsPassed: results.length, ...(TARGET === 'antigravity' ? { agyValidated } : {}), results }, null, 2))
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

main().catch(err => { console.error(err?.stack || String(err)); process.exit(1) })
