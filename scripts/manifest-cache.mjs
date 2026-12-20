/**
 * [INPUT]: NSH 0.10 的签名清单、包、更新公钥、双架构归档和上一版归档。
 * [OUTPUT]: 只恢复验签通过且与本轮输入相同的整套清单、差分包、热更新包与多语言说明。
 * [POS]: release.sh 的本地复用检查。此模块不签名。未命中时仍由 nsh update-manifest 生成。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const [action, entry, target, archives, base, output = target] = process.argv.slice(2)
const cache = join(dirname(target), 'signed-manifest')
const read = path => readFileSync(path, 'utf8')
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const files = (dir, pattern) => readdirSync(dir).filter(name => pattern.test(name)).sort()

// NSH 对清单原文和固定上下文一起签名。始终使用本轮应用内置的公钥。
function verifiedManifest (config, old) {
  const raw = readFileSync(join(old, 'latest.json'))
  const signature = Buffer.from(read(join(old, 'latest.json.sig')).trim(), 'base64')
  const x = Buffer.from(config.updater.publicKey, 'base64').toString('base64url')
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
  assert(verify(null, Buffer.concat([Buffer.from('nsh-updater-manifest\0'), raw]), key, signature),
    '清单签名不符')
  return JSON.parse(raw)
}

function signedFile (directory, name, item) {
  assert.equal(basename(name), name)
  assert.equal(item.url, base + '/' + name)
  const path = join(directory, name)
  assert.equal(hash(path), item.sha256, name + ' 摘要不符')
  if (item.size !== undefined) assert.equal(statSync(path).size, item.size)
}

// 两个包都先经 NSH 验签。时间戳和签名字节不同，应用声明、证书、文件表和负载必须逐项相同。
function checkedPackage (path, roots) {
  assert(roots.length > 0)
  execFileSync('nsh', ['verify', path, ...roots.flatMap(key => ['--root', key])], { stdio: 'pipe' })
  const bytes = readFileSync(path)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '4e53485001000000')
  const end = 12 + bytes.readUInt32LE(8)
  assert(end < bytes.length - 64)
  const meta = JSON.parse(bytes.subarray(12, end))
  assert(Number.isSafeInteger(meta.createdAt))
  delete meta.createdAt
  return { meta, payload: bytes.subarray(end, -64) }
}

function checkedFiles (config, tmp) {
  const old = tmp
  const { id, version, build } = config
  const manifest = verifiedManifest(config, old)
  assert.equal(manifest.id, id)
  assert.equal(manifest.version, version)
  assert.equal(manifest.notes, read(join(target, 'CHANGES.md')))
  const pkg = 'ai.qiaomu.sip-' + build + '.nshpkg'
  const selected = ['latest.json', 'latest.json.sig', pkg]
  assert.equal(manifest.package.version, version)
  assert.equal(manifest.package.build, build)
  signedFile(old, pkg, manifest.package)
  const roots = config.updater.packages.roots.map((key, i) => {
    const path = join(tmp, 'root-' + i + '.pub')
    writeFileSync(path, key + '\n')
    return path
  })
  const published = checkedPackage(join(old, pkg), roots)
  if (action === 'restore') {
    const fresh = checkedPackage(join(target, pkg), roots)
    assert.deepEqual(fresh.meta, published.meta, '热更新声明或文件表变化')
    assert(fresh.payload.equals(published.payload), '热更新内容变化')
  }
  const languages = Object.keys(manifest.localizedNotes ?? {}).sort()
  assert.deepEqual(files(target, /^CHANGES\..+\.md$/), languages.map(key => 'CHANGES.' + key + '.md'))
  for (const language of languages) {
    const name = 'notes.' + language + '.md'
    signedFile(old, name, manifest.localizedNotes[language])
    assert.equal(read(join(old, name)), read(join(target, 'CHANGES.' + language + '.md')))
    selected.push(name)
  }
  const platforms = ['macos-aarch64', 'macos-x86_64']
  assert.deepEqual(Object.keys(manifest.platforms).sort(), platforms)
  for (const platform of platforms) {
    const item = manifest.platforms[platform]
    const name = 'Sip-' + version + '-' + platform
    signedFile(target, name + '.tar.gz', item)
    for (const delta of item.deltas ?? []) {
      const patch = name + '.from-' + delta.from + '.patch'
      signedFile(old, patch, delta)
      selected.push(patch)
    }
  }
  return selected
}

function main () {
  assert(action === 'save' || action === 'restore')
  const config = JSON.parse(read(entry))
  const version = execFileSync('nsh', ['--version'], { encoding: 'utf8' }).trim()
  assert.match(version, /^nsh 0\.10\./)
  const previous = files(archives, /^Sip-.*-macos-.*\.(tar\.gz|zip)$/)
    .filter(name => !name.startsWith('Sip-' + config.version + '-'))
    .map(name => [name, hash(join(archives, name))])
  const tmp = mkdtempSync(join(dirname(resolve(target)), 'manifest-check-'))
  try {
    // 将校验和移交限定在同一份快照内。中途更新缓存不能替换已验签的文件。
    const source = action === 'restore' ? cache : target
    for (const name of files(source, /^(?:latest\.json(?:\.sig)?|notes\..+\.md|.+\.(?:nshpkg|patch))$/)) {
      copyFileSync(join(source, name), join(tmp, name))
    }
    const inputs = JSON.stringify([version, previous, hash(join(tmp, 'latest.json'))])
    if (action === 'restore') assert.equal(read(join(cache, 'inputs')), inputs, '差分基准变化')
    const selected = checkedFiles(config, tmp)
    const dest = action === 'save' ? cache : output
    mkdirSync(dest, { recursive: true })
    if (action === 'save') {
      writeFileSync(join(tmp, 'inputs'), inputs)
      selected.push('inputs')
    }
    for (const name of selected) renameSync(join(tmp, name), join(dest, name))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (action === 'restore' && !existsSync(join(cache, 'inputs'))) process.exit(3)
try {
  main()
} catch (err) {
  console.error('清单缓存未采用，' + err.message.split('\n')[0].slice(0, 140))
  process.exitCode = 3
}
