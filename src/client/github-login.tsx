/**
 * Device-code sign-in for the agent's GitHub account, rendered in the Deployment settings.
 *
 * The panel only relays what the CLI reports: the one-time code, the verification URL, and the
 * account the CLI confirms afterwards. No token crosses this boundary.
 */
import { useCallback } from 'react'
import type { LoginView } from '../app/github-login.ts'
import { usePoll } from './api.ts'
import { Button, Icon } from './controls.tsx'
import { usePanel } from './provider.tsx'
import { Hint, Section } from './widgets.tsx'

export function GithubLogin() {
  const { t, call } = usePanel()
  const load = useCallback(() => call('GET github/login'), [call])
  const { data, reload } = usePoll(load, [load], 3000)
  const view: LoginView | undefined = data
  const run = (request: () => Promise<unknown>) => { void request().then(() => reload()).catch(() => reload()) }
  return <Section title={t('githubLogin')} hint={t('githubLoginHint')}>
    {view?.state === 'pending' && <>
      <div className="dt-field">
        <span className="dt-field-head">{t('githubLoginCode')}</span>
        <span className="dt-mono">{view.code ?? '—'}</span>
      </div>
      {view.url && <p><a className="dt-link-external" href={view.url} target="_blank" rel="noreferrer">{t('githubLoginOpen')}</a></p>}
      <Hint>{t('githubLoginPending')}</Hint>
      <Button variant="ghost" size="sm" onClick={() => { run(() => call('DELETE github/login')) }}>{t('githubLoginCancel')}</Button>
    </>}
    {view?.state === 'authorized' && <p className="dt-ok" role="status">{t('githubLoginDone', { login: view.login ?? '' })}</p>}
    {view?.state === 'failed' && <p className="dt-error" role="alert">{t('githubLoginFailed', { detail: view.detail ?? '' })}</p>}
    {view?.state !== 'pending' && <Button variant="outline" size="sm" icon={<Icon name="user" size={14} />}
      onClick={() => { run(() => call('POST github/login')) }}>{view?.state === 'failed' ? t('githubLoginStart') : t('githubLogin')}</Button>}
  </Section>
}