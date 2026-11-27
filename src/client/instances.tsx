/** Sibling-instance page: lists the other Superagent deployments and starts them from the panel. */
import { useCallback } from 'react'
import type { InstanceState } from '../app/instances.ts'
import { Button, Icon } from './controls.tsx'
import { usePoll } from './api.ts'
import { useAction, usePanel, usePanelData } from './provider.tsx'

/** One instance row: its state, its panel URL, and a start action while it is not listening. */
function InstanceRow({ instance, onStart }: { instance: InstanceState; onStart: () => void }) {
  const { t } = usePanel()
  const { run, busy } = useAction(async () => { onStart() })
  const live = instance.status === 'running' && !!instance.url
  return <li className="dt-row">
    <div className="dt-row-main">
      <div className="dt-row-title">
        <span className={`dt-dot dt-dot-${live ? 'done' : instance.status === 'starting' ? 'ongoing' : 'idle'}`} />
        <strong>{instance.name}</strong>
        <span className="dt-row-badge">{t(`instance.${instance.status}`)}</span>
      </div>
      <div className="dt-row-meta">
        <span>{instance.profile}</span>
        <span>{t('instance.port')} {instance.port}</span>
        <span>{instance.detail}</span>
      </div>
      {instance.url && <div className="dt-row-actions">
        <a className="dt-link-external" href={instance.url} target="_blank" rel="noreferrer">{t('instance.open')}</a>
        <Button variant="ghost" size="sm" icon={<Icon name="copy" size={14} />}
          onClick={() => { void navigator.clipboard?.writeText(instance.url!) }}>{t('copy')}</Button>
      </div>}
    </div>
    {!live && <Button variant="outline" size="sm" disabled={busy || instance.status === 'starting'}
      icon={<Icon name="play" size={14} />} onClick={() => { void run() }}>{busy ? t('instance.starting') : t('instance.start')}</Button>}
  </li>
}

/** Lists configured sibling instances; polls so a start in progress turns into a live URL. */
export function InstanceStatus() {
  const { t, call, notify } = usePanel()
  const { reload: reloadState } = usePanelData()
  const load = useCallback(() => call('GET instances'), [call])
  const { data, error, reload } = usePoll(load, [load], 3000)
  const start = (id: string) => call('POST instances/:id/start', { id })
    .then(instance => { notify(instance.url ? `${instance.name}: ${t('instance.started')}` : t('instance.started')); void reload(); void reloadState() })
    .catch(failure => notify(String(failure instanceof Error ? failure.message : failure)))
  return <div className="dt-stack">
    <div className="dt-section-head"><h2>{t('tab.instances')}</h2>
      <Button variant="ghost" size="sm" icon={<Icon name="refresh" size={14} />} onClick={() => { void reload() }}>{t('refresh')}</Button>
    </div>
    <p className="dt-hint">{t('instance.intro')}</p>
    {error && <p className="dt-error" role="alert">{String(error.message)}</p>}
    {data && <ul className="dt-list">{data.map(instance => <InstanceRow key={instance.id} instance={instance}
      onStart={() => { void start(instance.id) }} />)}</ul>}
    {data && data.length === 0 && <p className="dt-hint">{t('instance.none')}</p>}
    {data && <p className="dt-hint">{t('instance.footer')}</p>}
  </div>
}
