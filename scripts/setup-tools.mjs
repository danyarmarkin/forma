import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const tools = fileURLToPath(new URL('../tools/', import.meta.url))
const releases = JSON.parse(await readFile(path.join(tools, 'releases.json'), 'utf8'))
const platform = `${process.platform}-${process.arch}`
const bin = path.join(tools, 'bin')

async function matchesVersion(binary, tool, version) {
  try {
    const { stdout } = await run(binary, ['--version'], { timeout: 10000 })
    const [name, installed] = stdout.split(/\s+/)
    return name === tool && installed === version
  } catch {
    return false
  }
}

async function downloadArchive(release, asset, target) {
  const sources = [
    `https://github.com/${release.repo}/releases/download/${release.tag}/${asset.name}`,
    `https://api.github.com/repos/${release.repo}/releases/assets/${asset.assetId}`
  ]
  const errors = []
  for (const source of sources) {
    try {
      await run('curl', [
        '--fail', '--location', '--silent', '--show-error', '--retry', '2',
        '--connect-timeout', '15', '--max-time', '300', '--proto', '=https',
        '--header', 'Accept: application/octet-stream', '--output', target, source
      ])
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(target)) hash.update(chunk)
      if (hash.digest('hex') !== asset.sha256) throw new Error('Контрольная сумма SHA-256 не совпадает.')
      return
    } catch (error) {
      errors.push(error.message)
    }
  }
  throw new Error(`Не удалось получить ${asset.name}.\n${errors.join('\n')}`)
}

async function locateBinary(directory, name) {
  const entries = await readdir(directory, { withFileTypes: true })
  if (entries.some(entry => entry.isFile() && entry.name === name)) return path.join(directory, name)
  for (const entry of entries.filter(entry => entry.isDirectory())) {
    const result = await locateBinary(path.join(directory, entry.name), name)
    if (result) return result
  }
}

async function install(tool, release) {
  const name = process.platform === 'win32' ? `${tool}.exe` : tool
  const destination = path.join(bin, name)
  if (await matchesVersion(destination, tool, release.version)) {
    console.log(`${tool} ${release.version} уже установлен.`)
    return
  }
  const asset = release.platforms[platform]
  if (!asset) throw new Error(`Для ${platform} нет сборки в установщике. Установите ${tool} через системный менеджер пакетов.`)
  // Stage inside bin so each verified executable can be installed with a single rename.
  const stage = await mkdtemp(path.join(bin, '.install-'))
  try {
    const archive = path.join(stage, asset.name)
    console.log(`Загружаю ${asset.name}…`)
    await downloadArchive(release, asset, archive)
    await run('tar', ['-xf', archive, '-C', stage])
    const binary = await locateBinary(stage, name)
    if (!binary) throw new Error(`В архиве отсутствует ${name}.`)
    await chmod(binary, 0o755)
    if (!await matchesVersion(binary, tool, release.version)) throw new Error(`Не удалось проверить версию ${name}.`)
    await rename(binary, destination)
    console.log(`Установлен ${tool} ${release.version}.`)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

try {
  await mkdir(bin, { recursive: true })
  for (const [tool, release] of Object.entries(releases)) await install(tool, release)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
