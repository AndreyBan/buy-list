import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { cpSync, mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import PocketBase from 'pocketbase'

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER = resolve(HERE, '..')
const BIN = join(SERVER, 'bin', 'pocketbase')

export const SECRET = 'test-secret'
export const SU_EMAIL = 'root@test.local'
export const SU_PASSWORD = 'root-test-password-1'

export interface Pb {
  url: string
  dir: string
  mailLog: string
  superuser: PocketBase
  stop(): Promise<void>
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', rej)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => res(port))
    })
  })
}

async function waitHealthy(url: string, proc: ChildProcess, logs: () => string) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`pocketbase exited early (${proc.exitCode}):\n${logs()}`)
    try {
      const r = await fetch(`${url}/api/health`)
      if (r.ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`pocketbase did not become healthy:\n${logs()}`)
}

let current: Pb | null = null

/** The PocketBase started by startPb() in this test file (module state is per-file in vitest). */
export function currentPb(): Pb {
  if (!current) throw new Error('startPb() was not called')
  return current
}

export interface StartOptions {
  /** Base URL for BUYLIST_N8N_URL (default: a closed port, so nothing answers). */
  n8nUrl?: string
  push?: boolean
  extraHooks?: string
  env?: Record<string, string>
}

export async function startPb(opts: StartOptions = {}): Promise<Pb> {
  if (!existsSync(BIN)) throw new Error(`${BIN} missing; run server/scripts/fetch-pocketbase.sh`)
  const dir = mkdtempSync(join(tmpdir(), 'buylist-pb-'))
  const mailLog = join(dir, 'mail.log')
  let hooks = join(SERVER, 'pb_hooks')
  if (opts.extraHooks) {
    const source = hooks
    hooks = join(dir, 'hooks')
    cpSync(source, hooks, { recursive: true })
    writeFileSync(join(hooks, 'test.pb.js'), opts.extraHooks)
  }
  const common = [
    '--dir', join(dir, 'pb_data'),
    '--migrationsDir', join(SERVER, 'pb_migrations'),
    '--hooksDir', hooks,
    '--publicDir', join(SERVER, 'pb_public'),
    '--hooksWatch=false',
  ]
  const env = {
    ...process.env,
    BUYLIST_SECRET: SECRET,
    PUBLIC_BASE_URL: 'http://test.local',
    BUYLIST_N8N_URL: opts.n8nUrl ?? 'http://127.0.0.1:9', // default: nothing listens here
    BUYLIST_MAIL_LOG: mailLog,
    BUYLIST_PUSH_ENABLED: opts.push ? '1' : '0',
    ...opts.env,
  }

  execFileSync(BIN, ['superuser', 'upsert', SU_EMAIL, SU_PASSWORD, ...common], { env, stdio: 'pipe' })

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const proc = spawn(BIN, ['serve', '--http', `127.0.0.1:${port}`, ...common], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  proc.stdout!.on('data', (d) => (out += d))
  proc.stderr!.on('data', (d) => (out += d))

  try {
    await waitHealthy(url, proc, () => out)
  } catch (e) {
    proc.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
    throw e
  }

  const superuser = new PocketBase(url)
  superuser.autoCancellation(false)
  await superuser.collection('_superusers').authWithPassword(SU_EMAIL, SU_PASSWORD)

  current = {
    url,
    dir,
    mailLog,
    superuser,
    async stop() {
      if (proc.exitCode === null) {
        const exited = new Promise((r) => proc.once('exit', r))
        proc.kill('SIGTERM')
        await exited
      }
      rmSync(dir, { recursive: true, force: true })
      current = null
    },
  }
  return current
}
