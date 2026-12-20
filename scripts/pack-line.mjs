#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Standalone 10-Slot Compatibility-Line Packager & Verifier for codex-unitflow

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { buildClientPlugin, checkClientPluginFreshness } from './build-bundle.mjs'
import {
  ARCHIVE_BASES,
  COMPAT_FILENAMES,
  buildSlotArtifactPlan,
  validateLineTable,
} from '../compat/client-compat-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const TARGET = "codex"

function sha256Bytes(buf) { return createHash('sha256').update(buf).digest('hex') }
function sha512Bytes(buf) { return createHash('sha512').update(buf).digest('hex') }
function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

function buildForbiddenHostPathRegex() {
  const parts = ['\\/run\\/media\\/']
  const home = os.homedir()
  if (home && home !== '/' && home !== '/root' && !/^\/(tmp|var|etc)$/i.test(home) && home.length > 3) {
    parts.push(`${escapeRegExp(home)}(?:[\\\\/]|$)`)
  }
  return new RegExp(parts.join('|'), 'i')
}

function copyTreeFiltered(src, dst) {
  const lst = fs.lstatSync(src)
  if (lst.isSymbolicLink()) throw new Error(`SYMLINK_REJECTED: ${src}`)
  if (lst.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true })
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === '.DS_Store' || ent.name === '__pycache__' || ent.name.startsWith('.vendor.')) continue
      copyTreeFiltered(path.join(src, ent.name), path.join(dst, ent.name))
    }
    return
  }
  if (lst.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    fs.chmodSync(dst, (lst.mode & 0o111) ? 0o755 : 0o644)
  }
}

function scanTreePortability(rootDir) {
  const forbiddenRe = buildForbiddenHostPathRegex()
  const leaks = []
  let fileCount = 0
  function walk(absDir, relPrefix) {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const abs = path.join(absDir, ent.name)
      const rel = relPrefix ? path.posix.join(relPrefix, ent.name) : ent.name
      const lst = fs.lstatSync(abs)
      if (lst.isSymbolicLink()) throw new Error(`SYMLINK_IN_SLOT_ARCHIVE: ${rel}`)
      if (lst.isDirectory()) walk(abs, rel)
      else if (lst.isFile()) {
        fileCount += 1
        if (lst.size <= 2 * 1024 * 1024 && /\.(mjs|cjs|js|ts|json|md|toml|yml|yaml|html|css|svg|txt)$/i.test(ent.name)) {
          if (forbiddenRe.test(fs.readFileSync(abs, 'utf8'))) leaks.push(rel)
        }
      }
    }
  }
  walk(rootDir, '')
  if (leaks.length > 0) throw new Error(`SLOT_PORTABILITY_LEAK [${TARGET}]: ${leaks.join(', ')}`)
  return fileCount
}

const FIXED_TAR_MTIME_SEC = Math.floor(Date.UTC(2026, 0, 1, 0, 0, 0) / 1000)

function makeTarHeader({ name, mode, size, mtimeSec, typeflag, prefix = '' }) {
  const hdr = Buffer.alloc(512, 0)
  Buffer.from(name, 'utf8').copy(hdr, 0, 0, 100)
  hdr.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii')
  hdr.write('0000000\0', 108, 8, 'ascii')
  hdr.write('0000000\0', 116, 8, 'ascii')
  hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  hdr.write(mtimeSec.toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii')
  hdr.fill(0x20, 148, 156)
  hdr.write(typeflag, 156, 1, 'ascii')
  hdr.write('ustar\0', 257, 6, 'ascii')
  hdr.write('00', 263, 2, 'ascii')
  hdr.write('root\0', 265, 5, 'ascii')
  hdr.write('root\0', 297, 5, 'ascii')
  hdr.write('0000000\0', 329, 8, 'ascii')
  hdr.write('0000000\0', 337, 8, 'ascii')
  if (prefix) Buffer.from(prefix, 'utf8').copy(hdr, 345, 0, 155)
  let sum = 0
  for (let i = 0; i < 512; i++) sum += hdr[i]
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return hdr
}

function makePaxPathBlocks(fullPath) {
  let payload = `path=${fullPath}\n`
  let len = Buffer.byteLength(payload, 'utf8') + 1
  while (true) {
    const rec = `${len} ${payload}`
    const actual = Buffer.byteLength(rec, 'utf8')
    if (actual === len) {
      const data = Buffer.from(rec, 'utf8')
      const paxName = `PaxHeaders.0/${path.posix.basename(fullPath).slice(0, 60)}`
      const hdr = makeTarHeader({ name: paxName, mode: 0o644, size: data.byteLength, mtimeSec: FIXED_TAR_MTIME_SEC, typeflag: 'x' })
      const pad = (512 - (data.byteLength % 512)) % 512
      return pad ? [hdr, data, Buffer.alloc(pad, 0)] : [hdr, data]
    }
    len = actual
  }
}

function splitUstarName(tarPath) {
  const bytes = Buffer.byteLength(tarPath, 'utf8')
  const asciiOnly = /^[\x20-\x7e]+$/.test(tarPath)
  if (asciiOnly && bytes <= 100) return { name: tarPath, prefix: '', needsPax: false }
  if (asciiOnly) {
    let idx = tarPath.lastIndexOf('/')
    while (idx > 0) {
      const prefix = tarPath.slice(0, idx)
      const name = tarPath.slice(idx + 1)
      if (Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100 && name.length > 0) {
        return { name, prefix, needsPax: false }
      }
      idx = tarPath.lastIndexOf('/', idx - 1)
    }
  }
  const fallbackName = path.posix.basename(tarPath).replace(/[^\x20-\x7e]/g, '_').slice(0, 99) || 'entry'
  return { name: fallbackName, prefix: '', needsPax: true }
}

function createDeterministicTarball(parentDir, topDirName, outTgzPath) {
  const topAbs = path.join(parentDir, topDirName)
  const entries = []
  function collect(absDir, relPosix) {
    entries.push({ tarPath: `${relPosix}/`, isDir: true, mode: 0o755, absPath: absDir })
    const kids = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
      Buffer.compare(Buffer.from(a.name, 'utf8'), Buffer.from(b.name, 'utf8')),
    )
    for (const ent of kids) {
      const abs = path.join(absDir, ent.name)
      const childRel = path.posix.join(relPosix, ent.name)
      const lst = fs.lstatSync(abs)
      if (lst.isSymbolicLink()) throw new Error(`SYMLINK_IN_TAR_SOURCE: ${childRel}`)
      if (lst.isDirectory()) collect(abs, childRel)
      else if (lst.isFile()) {
        const isExec = (lst.mode & 0o111) !== 0
          || childRel.endsWith('/bin/launch-mcp-unitflow.mjs')
          || childRel.endsWith('/bin/mcp-unitflow-server.mjs')
        entries.push({ tarPath: childRel, isDir: false, mode: isExec ? 0o755 : 0o644, absPath: abs })
      }
    }
  }
  collect(topAbs, topDirName)
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.tarPath, 'utf8'), Buffer.from(b.tarPath, 'utf8')))

  const chunks = []
  for (const e of entries) {
    const data = e.isDir ? Buffer.alloc(0) : fs.readFileSync(e.absPath)
    const { name, prefix, needsPax } = splitUstarName(e.tarPath)
    if (needsPax) chunks.push(...makePaxPathBlocks(e.tarPath))
    chunks.push(makeTarHeader({
      name,
      prefix,
      mode: e.mode,
      size: data.byteLength,
      mtimeSec: FIXED_TAR_MTIME_SEC,
      typeflag: e.isDir ? '5' : '0',
    }))
    if (data.byteLength > 0) {
      chunks.push(data)
      const pad = (512 - (data.byteLength % 512)) % 512
      if (pad) chunks.push(Buffer.alloc(pad, 0))
    }
  }
  chunks.push(Buffer.alloc(1024, 0))
  const gz = gzipSync(Buffer.concat(chunks), { level: 9 })
  // Normalize RFC 1952 gzip header MTIME=0 and OS=Unix(3) for 3-OS bit-for-bit reproducibility
  gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0; gz[9] = 3
  fs.writeFileSync(outTgzPath, gz)
}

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

function loadLines({ baseVersion = null, channel = null, rev = null } = {}) {
  const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'compat', 'lines.json'), 'utf8'))
  validateLineTable(raw, TARGET)
  if (!baseVersion && !channel && (rev === null || rev === undefined)) return raw
  return raw.map(row => {
    const m = /^(\d+\.\d+\.\d+)-(rc|release)([1-9]\d*)([0-9])$/.exec(String(row.packageVersion ?? ''))
    const b = baseVersion ?? (m ? m[1] : '0.1.0')
    const c = channel ?? (m ? m[2] : 'rc')
    const r = rev ?? (m ? Number(m[3]) : 1)
    if (!/^\d+\.\d+\.\d+$/.test(b)) throw new Error(`INVALID_BASE_VERSION: ${b}`)
    if (c !== 'rc' && c !== 'release') throw new Error(`INVALID_CHANNEL: ${c}`)
    if (!Number.isInteger(r) || r < 1) throw new Error(`INVALID_REV: ${r}`)
    return { ...row, packageVersion: `${b}-${c}${r}${row.slot}` }
  })
}

function archiveFileName(line) {
  return `${ARCHIVE_BASES[TARGET]}-${line.packageVersion}.tgz`
}

function stageSlotTree(line, stagePkgDir) {
  copyTreeFiltered(path.join(repoRoot, 'unitflow-mproto'), stagePkgDir)
  const compatDst = path.join(stagePkgDir, 'compat')
  fs.mkdirSync(compatDst, { recursive: true })
  fs.copyFileSync(path.join(repoRoot, 'compat', 'lines.json'), path.join(compatDst, 'lines.json'))
  fs.copyFileSync(path.join(repoRoot, 'compat', 'client-compat-engine.mjs'), path.join(compatDst, 'client-compat-engine.mjs'))
  fs.copyFileSync(path.join(repoRoot, 'compat', 'shims.mjs'), path.join(compatDst, 'shims.mjs'))

  const plan = buildSlotArtifactPlan(TARGET, line)
  for (const rel of plan.removeFiles) {
    fs.rmSync(path.join(stagePkgDir, rel), { recursive: true, force: true })
  }
  for (const [rel, content] of Object.entries(plan.writeFiles)) {
    const abs = path.join(stagePkgDir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, { mode: 0o644 })
  }
  fs.chmodSync(path.join(stagePkgDir, 'bin', 'launch-mcp-unitflow.mjs'), 0o755)
  const fileCount = scanTreePortability(stagePkgDir)
  return { plan, fileCount }
}

export function packLines({ slots = null, refreshVendor = true, baseVersion = null, channel = null, rev = null } = {}) {
  if (refreshVendor) buildClientPlugin()
  else checkClientPluginFreshness()
  const lines = loadLines({ baseVersion, channel, rev })
  const selected = slots ? new Set(slots) : new Set(lines.map(l => l.slot))
  const distDir = path.join(repoRoot, 'dist', 'lines')
  fs.mkdirSync(distDir, { recursive: true })
  const compatFile = COMPAT_FILENAMES[TARGET]
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `uf-pack-${TARGET}-`))
  const compatOut = []
  const sumsOut = {}
  try {
    for (const line of lines) {
      const tgzName = archiveFileName(line)
      const tgzPath = path.join(distDir, tgzName)
      if (!selected.has(line.slot) && fs.existsSync(tgzPath)) {
        const bytes = fs.readFileSync(tgzPath)
        const plan = buildSlotArtifactPlan(TARGET, line)
        compatOut.push({ ...plan.compatReceipt, archive: tgzName, size: bytes.byteLength, sha256: sha256Bytes(bytes), sha512: sha512Bytes(bytes) })
        sumsOut[tgzName] = { size: bytes.byteLength, sha256: sha256Bytes(bytes), sha512: sha512Bytes(bytes) }
        continue
      }
      const slotTmp = path.join(tmpRoot, `slot-${line.slot}`)
      const pkgDir = path.join(slotTmp, 'package')
      fs.mkdirSync(pkgDir, { recursive: true })
      const { plan, fileCount } = stageSlotTree(line, pkgDir)
      const tmpTgz = path.join(distDir, `.${tgzName}.tmp.${process.pid}`)
      try {
        createDeterministicTarball(slotTmp, 'package', tmpTgz)
        fs.renameSync(tmpTgz, tgzPath)
        fs.chmodSync(tgzPath, 0o644)
      } catch (err) {
        fs.rmSync(tmpTgz, { force: true })
        throw err
      }
      const bytes = fs.readFileSync(tgzPath)
      const sha256 = sha256Bytes(bytes)
      const sha512 = sha512Bytes(bytes)
      compatOut.push({ ...plan.compatReceipt, archive: tgzName, bundledFileCount: fileCount, size: bytes.byteLength, sha256, sha512 })
      sumsOut[tgzName] = { size: bytes.byteLength, sha256, sha512 }
    }
    fs.writeFileSync(path.join(distDir, compatFile), JSON.stringify(compatOut, null, 2) + '\n', { mode: 0o644 })
    fs.writeFileSync(path.join(distDir, 'SHA256SUMS.json'), JSON.stringify({ schema: 1, target: TARGET, slotCount: compatOut.length, archives: sumsOut }, null, 2) + '\n', { mode: 0o644 })
    return { ok: true, mode: 'pack', target: TARGET, slotCount: compatOut.length, archives: compatOut.map(r => ({ slot: r.slot, archive: r.archive, sha256: r.sha256.slice(0, 16) })) }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

export function checkLines({ slots = null, baseVersion = null, channel = null, rev = null } = {}) {
  checkClientPluginFreshness()
  const lines = loadLines({ baseVersion, channel, rev })
  const selected = slots ? new Set(slots) : new Set(lines.map(l => l.slot))
  const distDir = path.join(repoRoot, 'dist', 'lines')
  const compatFile = COMPAT_FILENAMES[TARGET]
  const compatList = JSON.parse(fs.readFileSync(path.join(distDir, compatFile), 'utf8'))
  const sumsDoc = JSON.parse(fs.readFileSync(path.join(distDir, 'SHA256SUMS.json'), 'utf8'))
  assert.equal(compatList.length, 10)
  assert.equal(sumsDoc.slotCount, 10)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `uf-check-${TARGET}-`))
  const verified = []
  try {
    for (const line of lines) {
      if (!selected.has(line.slot)) continue
      const tgzName = archiveFileName(line)
      const tgzPath = path.join(distDir, tgzName)
      const bytes = fs.readFileSync(tgzPath)
      const actualSha256 = sha256Bytes(bytes)
      const actualSha512 = sha512Bytes(bytes)
      const compatRow = compatList.find(r => r.slot === line.slot)
      assert.equal(compatRow.archive, tgzName)
      assert.equal(compatRow.sha256, actualSha256)
      assert.equal(compatRow.sha512, actualSha512)
      assert.equal(sumsDoc.archives[tgzName].sha256, actualSha256)
      const unpackDir = path.join(tmpRoot, `slot-${line.slot}`)
      fs.mkdirSync(unpackDir, { recursive: true })
      extractTarGz(tgzPath, unpackDir)
      const pkgDir = path.join(unpackDir, 'package')
      scanTreePortability(pkgDir)
      const expectedPlan = buildSlotArtifactPlan(TARGET, line)
      for (const rem of expectedPlan.removeFiles) assert.equal(fs.existsSync(path.join(pkgDir, rem)), false)
      for (const [rel, exp] of Object.entries(expectedPlan.writeFiles)) {
        assert.equal(fs.readFileSync(path.join(pkgDir, rel), 'utf8'), exp)
      }
      const compatOut = JSON.parse(execFileSync(process.execPath, [path.join(pkgDir, 'bin', 'launch-mcp-unitflow.mjs'), '--print-compat'], { encoding: 'utf8' }))
      assert.equal(compatOut.ok, true)
      assert.equal(compatOut.slot, line.slot)
      assert.equal(compatOut.bundledRuntimeResolved, true)
      verified.push({ slot: line.slot, archive: tgzName, sha256: actualSha256.slice(0, 16) })
    }
    return { ok: true, mode: 'check', target: TARGET, verifiedCount: verified.length, verified }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argv = process.argv.slice(2)
  let check = false, slots = null, refreshVendor = true, baseVersion = null, channel = null, rev = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--check') check = true
    else if (a === '--no-refresh-vendor') refreshVendor = false
    else if (a === '--all') slots = null
    else if (a === '--slot' && argv[i + 1]) slots = (slots || []).concat(Number(argv[++i]))
    else if (a === '--base-version' && argv[i + 1]) baseVersion = argv[++i]
    else if (a === '--channel' && argv[i + 1]) channel = argv[++i]
    else if (a === '--rev' && argv[i + 1]) rev = Number(argv[++i])
  }
  const out = check ? checkLines({ slots, baseVersion, channel, rev }) : packLines({ slots, refreshVendor, baseVersion, channel, rev })
  process.stdout.write(JSON.stringify(out, null, 2) + '\n')
}
