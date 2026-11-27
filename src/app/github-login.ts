/**
 * GitHub device-flow login for the agent's CLI.
 *
 * The agent acts as whatever account its shim is signed in to, so a deployment can fail with
 * "the agent GitHub CLI cannot read its account" before any account exists. This service starts
 * `gh auth login --web`, captures the one-time code and verification URL the CLI prints, and polls
 * the CLI until it confirms the account. The panel shows the code and only relays what the CLI
 * reports, so no token ever passes through the panel.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'

export type LoginState = 'idle' | 'pending' | 'authorized' | 'failed'
export interface LoginView {
  state: LoginState
  /** One-time code to enter at the verification URL, present while pending. */
  code?: string
  /** Verification URL from the CLI, present while pending. */
  url?: string
  /** Account the CLI reported after a successful login. */
  login?: string
  /** Why the last attempt failed, or what the CLI printed before the code appeared. */
  detail?: string
}

const CODE = /code \(([A-Z0-9]{4}-[A-Z0-9]{4})\)/i
const VERIFY = /(https:\/\/github\.com\/login\/device)/
const TIMEOUT_MS = 10 * 60_000

/** Runs one CLI command to completion and returns its stdout. */
function run(cli: string, args: readonly string[], timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${cli} ${args.join(' ')} timed out`)) }, timeoutMs)
    child.stdout.on('data', chunk => { out += String(chunk) })
    child.stderr.on('data', chunk => { err += String(chunk) })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(err.trim() || out.trim() || `exited with ${code}`))
    })
  })
}

export class GithubLogin {
  private view: LoginView = { state: 'idle' }
  private child?: ChildProcess
  private timer?: ReturnType<typeof setTimeout>

  constructor(ctx: Context) {
    ctx.effect(() => () => { this.cancel() })
  }

  status(): LoginView { return this.view }

  /**
   * Start a login for the given CLI. A second start while one is pending returns the running flow
   * so the panel can reload and still show the same code.
   */
  async start(cli: string): Promise<LoginView> {
    if (this.view.state === 'pending') return this.view
    this.cancel()
    this.view = { state: 'pending' }
    const child = this.child = spawn(cli, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let transcript = ''
    const read = (chunk: Buffer) => {
      transcript += String(chunk)
      const code = CODE.exec(transcript)?.[1]
      const url = VERIFY.exec(transcript)?.[1]
      if (code && url) this.view = { state: 'pending', code, url }
      // Keep the raw text only until it is understood, so a failure can explain itself.
      else this.view = { state: 'pending', code, url }
      if (transcript.length > 8000) transcript = transcript.slice(-4000)
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    this.timer = setTimeout(() => { this.fail('登录等待超时，请重试。') }, TIMEOUT_MS)
    child.once('error', error => this.fail(error.message))
    child.once('close', async code => {
      if (this.view.state !== 'pending') return
      if (code === 0) await this.confirm(cli, transcript)
      else this.fail(transcript.trim() || `gh auth login 退出码 ${code}`)
    })
    // Give the CLI a moment to print the code before answering the panel.
    await new Promise(resolve => setTimeout(resolve, 1500))
    return this.view
  }

  /** Re-check the account after the flow finishes; the CLI, not the panel, is the authority. */
  private async confirm(cli: string, transcript: string): Promise<void> {
    try {
      const login = (await run(cli, ['api', 'user', '--jq', '.login'])).trim()
      if (!login) return this.fail(transcript.trim() || 'gh 没有报告账号。')
      this.clearTimer()
      this.child = undefined
      this.view = { state: 'authorized', login }
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error))
    }
  }

  private fail(detail: string): void {
    this.clearTimer()
    this.child = undefined
    this.view = { state: 'failed', detail: detail.slice(0, 600) }
  }

  private clearTimer(): void { if (this.timer) { clearTimeout(this.timer); this.timer = undefined } }

  cancel(): void {
    this.clearTimer()
    if (this.child) { try { this.child.kill() } catch { /* already gone */ } this.child = undefined }
    if (this.view.state === 'pending') this.view = { state: 'idle' }
  }
}