/**
 * Device-flow setup for the Feishu bot CLI, rendered in the Deployment settings.
 *
 * The agent's Feishu Source needs a bot-only lark-cli. When the stored app secret cannot be read
 * (for example the keychain entry is tied to another user), every API call fails with
 * `invalid_client`. `lark-cli config init --new` prints a verification URL and blocks until the
 * operator completes setup in the browser; this service captures that URL and polls the CLI until
 * the bot identity is ready, exactly the way the GitHub sign-in flow works.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'

export type LoginState = 'idle' | 'pending' | 'authorized' | 'failed'
export interface LoginView {
  state: LoginState
  /** Verification URL from the CLI, present while pending. */
  url?: string
  /** Short user code shown on the verification page. */
  code?: string
  /** App id the CLI reports after setup succeeds. */
  appId?: string
  /** Bot open id the CLI reports after setup succeeds. */
  botId?: string
  /** Why the last attempt failed. */
  detail?: string
}

const VERIFY = /(https:\/\/open\.(?:feishu|larksuite)\.cn\/page\/cli\?[^\s]+)/
const USER_CODE = /user_code=([A-Z0-9-]+)/i
const AUTH_APP = /"appId"\s*:\s*"([^"]+)"/
const TIMEOUT_MS = 10 * 60_000

/** Run one CLI command to completion and capture stdout. */
function run(cli: string, args: readonly string[], env: Record<string, string | undefined>, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env })
    let out = '', err = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`lark-cli ${args.join(' ')} timed out`)) }, timeoutMs)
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

export class FeishuLogin {
  private view: LoginView = { state: 'idle' }
  private child?: ChildProcess
  private timer?: ReturnType<typeof setTimeout>

  constructor(ctx: Context) { ctx.effect(() => () => this.cancel()) }

  status(): LoginView { return this.view }

  /** Start `config init --new` for the given lark-cli, using its pinned config directory. */
  async start(cli: string, env: Record<string, string | undefined>): Promise<LoginView> {
    if (this.view.state === 'pending') return this.view
    this.cancel()
    this.view = { state: 'pending' }
    const child = this.child = spawn(cli, ['config', 'init', '--new', '--brand', 'feishu'], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env,
    })
    let transcript = ''
    const read = (chunk: Buffer) => {
      transcript = (transcript + String(chunk)).slice(-16000)
      const url = VERIFY.exec(transcript)?.[1]
      const code = USER_CODE.exec(url ?? '')?.[1]
      this.view = { state: 'pending', url, code }
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    this.timer = setTimeout(() => this.fail('飞书配置等待超时，请重试。'), TIMEOUT_MS)
    child.once('error', error => this.fail(error.message))
    child.once('close', async code => {
      if (this.view.state !== 'pending') return
      if (code === 0) await this.confirm(cli, env)
      else this.fail(transcript.trim() || `lark-cli config init 退出码 ${code}`)
    })
    // Give the CLI a moment to print the verification URL before answering the panel.
    await new Promise(resolve => setTimeout(resolve, 2500))
    return this.view
  }

  /** After setup, confirm the bot identity and read its app id through the CLI. */
  private async confirm(cli: string, env: Record<string, string | undefined>): Promise<void> {
    try {
      const status = await run(cli, ['auth', 'status'], env)
      const appId = AUTH_APP.exec(status)?.[1]
      const info = await run(cli, ['api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'ndjson'], env)
      const botId = /"open_id"\s*:\s*"(ou_[^"]+)"/.exec(info)?.[1]
      this.clearTimer()
      this.child = undefined
      this.view = { state: 'authorized', appId, botId }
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