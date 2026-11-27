/**
 * Manages sibling dsh-superagent instances from the panel.
 *
 * A sibling is another DSH profile running its own Superagent for another repository. It is started
 * with WMI Win32_Process.Create so it is NOT a child of the panel's process tree: a normal spawn's
 * child inherits DSH's Windows job object and is killed when DSH restarts. WMI processes are owned
 * by the service manager, so they survive panel reloads and DSH restarts.
 *
 * A bounded watchdog restarts an instance that exits, so a sibling follows the main DSH's lifetime
 * without a scheduled task. The one-time panel token is captured by having the launcher write the
 * child's stdout to a file, which this service reads and publishes to the panel.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { connect } from 'node:net'
import { execFile } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'

/** One configured sibling instance. */
export interface InstanceSpec {
  id: string
  name: string
  profile: string
  port: number
  /** The executable launcher (the real .exe, not a .cmd). */
  command: string
  /** The Electron entry script run by `command` with ELECTRON_RUN_AS_NODE=1. */
  entry: string
}
export interface InstanceState extends InstanceSpec {
  status: 'running' | 'starting' | 'stopped' | 'failed'
  url: string | undefined
  detail: string
}

const URL_LINE = /https?:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/
const WATCH_INTERVAL_MS = 10_000
const START_TIMEOUT_MS = 30_000

function readSpecs(path: string): InstanceSpec[] {
  if (!existsSync(path)) return []
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is InstanceSpec => {
      const row = item as Partial<InstanceSpec>
      return typeof row?.id === 'string' && typeof row?.name === 'string' && typeof row?.profile === 'string'
        && Number.isInteger(row.port) && typeof row.command === 'string' && typeof row.entry === 'string'
    })
  } catch { return [] }
}

/** Run PowerShell to create a process through WMI, which escapes DSH's job object. */
function wmiCreate(spec: InstanceSpec, outFile: string, errFile: string): Promise<number> {
  // cmd.exe sets ELECTRON_RUN_AS_NODE for the child; its stdout/stderr go to files so the real
  // (unmasked) token can be read back.
  const launch = `set ELECTRON_RUN_AS_NODE=1&& "${spec.command}" "${spec.entry}" --profile ${spec.profile} --no-open`
  // UNC stateDir (`//localhost/C$/...`) is awkward for cmd redirection; use a plain drive path.
  const local = (file: string): string => file.replace(/^\\\\localhost\\C\$/i, 'C:').replace(/^\/\/localhost\/C\$/i, 'C:')
  const commandLine = `cmd.exe /c ${launch} > "${local(outFile)}" 2> "${local(errFile)}"`
  // Pass the command line through an environment variable so PowerShell never has to parse the
  // embedded quotes, spaces and `C$` — JSON.stringify escaping produced an invalid PS string.
  const ps = `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine = $env:DSH_LAUNCH_CMD}; if ($r.ReturnValue -ne 0) { throw "WMI create failed with $($r.ReturnValue)" }; $r.ProcessId`
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', ps],
      { windowsHide: true, timeout: 20_000, env: { ...process.env, DSH_LAUNCH_CMD: commandLine } }, (error, stdout) => {
        if (error) return reject(new Error(`Could not start ${spec.profile}: ${error.message}`))
        const pid = Number(stdout.trim())
        if (!Number.isInteger(pid) || pid <= 0) return reject(new Error(`WMI did not return a process id for ${spec.profile}`))
        resolve(pid)
      })
  })
}

export class InstanceManager {
  private readonly path: string
  private readonly dir: string
  private readonly watched = new Map<string, number>()
  private readonly starting = new Set<string>()
  private timer?: ReturnType<typeof setInterval>

  constructor(ctx: Context, stateDir: string) {
    this.path = join(stateDir, 'instances.json')
    this.dir = stateDir
    // The watchdog is the lifetime guarantee: while the main DSH is alive, a sibling that exits is
    // brought back. It runs inside the main plugin, so it stops with DSH rather than outliving it.
    this.timer = setInterval(() => { void this.watch() }, WATCH_INTERVAL_MS)
    ctx.effect(() => () => { if (this.timer) clearInterval(this.timer) })
    void this.watch()
  }

  private async watch(): Promise<void> {
    for (const spec of readSpecs(this.path)) {
      if (this.starting.has(spec.id)) continue
      const alive = await this.listening(spec)
      if (alive) continue
      // Auto-restart only when the instance was started at least once by this manager.
      if (!this.watched.has(spec.id)) continue
      try { await this.spawn(spec) } catch { /* retried next tick */ }
    }
  }

  private async listening(spec: InstanceSpec): Promise<boolean> {
    return new Promise(resolve => {
      const socket = connect({ host: '127.0.0.1', port: spec.port })
      const done = (value: boolean) => { socket.destroy(); resolve(value) }
      socket.setTimeout(1200)
      socket.once('connect', () => done(true))
      socket.once('error', () => done(false))
      socket.once('timeout', () => done(false))
    })
  }

  private urlPath(id: string): string { return join(this.dir, `instance-${id}.url`) }
  private outPath(id: string): string { return join(this.dir, `instance-${id}.stdout.log`) }
  private errPath(id: string): string { return join(this.dir, `instance-${id}.stderr.log`) }

  private savedUrl(id: string): string | undefined {
    const path = this.urlPath(id)
    if (!existsSync(path)) return undefined
    try { return readFileSync(path, 'utf8').trim() || undefined } catch { return undefined }
  }

  /** Capture the real token from the launcher's stdout file into the URL file the panel reads. */
  private async captureUrl(spec: InstanceSpec): Promise<string | undefined> {
    const path = this.outPath(spec.id)
    const started = Date.now()
    while (Date.now() - started < START_TIMEOUT_MS) {
      if (existsSync(path)) {
        try {
          const text = readFileSync(path, 'utf8')
          const match = URL_LINE.exec(text)
          if (match) {
            writeFileSync(this.urlPath(spec.id), match[0] + '\n', { mode: 0o600 })
            return match[0]
          }
        } catch { /* file still being written */ }
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    return undefined
  }

  private async spawn(spec: InstanceSpec): Promise<InstanceState> {
    this.starting.add(spec.id)
    try {
      // Clear the old stdout so a stale token from a previous run is never picked up.
      writeFileSync(this.outPath(spec.id), '', { mode: 0o600 })
      writeFileSync(this.errPath(spec.id), '', { mode: 0o600 })
      const pid = await wmiCreate(spec, this.outPath(spec.id), this.errPath(spec.id))
      this.watched.set(spec.id, pid)
      const url = await this.captureUrl(spec)
      if (!url) throw new Error(`${spec.profile} did not expose a panel URL within ${START_TIMEOUT_MS / 1000}s`)
      return { ...spec, status: 'running', url, detail: 'Started' }
    } finally { this.starting.delete(spec.id) }
  }

  async list(): Promise<InstanceState[]> {
    return Promise.all(readSpecs(this.path).map(async spec => {
      const alive = await this.listening(spec)
      if (alive) return { ...spec, status: 'running', url: this.savedUrl(spec.id), detail: 'Listening' }
      return { ...spec, status: 'stopped', url: undefined, detail: 'Not running' }
    }))
  }

  async start(id: string): Promise<InstanceState> {
    const spec = readSpecs(this.path).find(item => item.id === id)
    if (!spec) throw new Error(`Unknown instance: ${id}`)
    if (await this.listening(spec)) return { ...spec, status: 'running', url: this.savedUrl(spec.id), detail: 'Already listening' }
    return this.spawn(spec)
  }
}
