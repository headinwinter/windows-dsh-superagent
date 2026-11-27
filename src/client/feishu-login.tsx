/**
 * Device-flow setup for the Feishu bot, rendered in the Deployment settings.
 * The panel relays the verification URL and short user code the CLI prints; the credential is
 * written by lark-cli into its own config directory and never passes through the panel.
 */
import { useCallback } from 'react'
import type { LoginView } from '../app/feishu-login.ts'
import { usePoll } from './api.ts'
import { Button, Icon } from './controls.tsx'
import { usePanel } from './provider.tsx'
import { Hint, Section } from './widgets.tsx'

export function FeishuLogin() {
  const { t, call } = usePanel()
  const load = useCallback(() => call('GET feishu/login'), [call])
  const { data, reload } = usePoll(load, [load], 3000)
  const view: LoginView | undefined = data
  const run = (request: () => Promise<unknown>) => { void request().then(() => reload()).catch(() => reload()) }
  return <Section title={t('feishuLogin')} hint={t('feishuLoginHint')}>
    {view?.state === 'pending' && <>
      {view.code && <div className="dt-field">
        <span className="dt-field-head">{t('feishuLoginCode')}</span>
        <span className="dt-mono">{view.code}</span>
      </div>}
      {view.url && <p><a className="dt-link-external" href={view.url} target="_blank" rel="noreferrer">{t('feishuLoginOpen')}</a></p>}
      <Hint>{t('feishuLoginPending')}</Hint>
      <Button variant="ghost" size="sm" onClick={() => { run(() => call('DELETE feishu/login')) }}>{t('feishuLoginCancel')}</Button>
    </>}
    {view?.state === 'authorized' && <p className="dt-ok" role="status">{t('feishuLoginDone', { app: view.appId ?? '', bot: view.botId ?? '' })}</p>}
    {view?.state === 'failed' && <p className="dt-error" role="alert">{t('feishuLoginFailed', { detail: view.detail ?? '' })}</p>}
    {view?.state !== 'pending' && <Button variant="outline" size="sm" icon={<Icon name="message" size={14} />}
      onClick={() => { run(() => call('POST feishu/login')) }}>{view?.state === 'failed' ? t('feishuLoginStart') : t('feishuLogin')}</Button>}
  </Section>
}