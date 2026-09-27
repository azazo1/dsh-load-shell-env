/**
 * 对话区的环境 tab: 编辑当前会话一份临时 env.
 *
 * 草稿点应用才进 Host 内存; 切走 tab 再回来草稿还在 (浏览器内存), 刷新页面则回到
 * Host 已应用的文本. 总开关关掉时仍可编辑, 只是命令不会注入.
 * @module dsh-load-shell-env/client/session-env-view
 */

import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { useEffect, type ReactNode } from 'react'
import type { ShellEnvLocaleKey } from './locales.ts'
import type { SessionEnvViewFace, SessionEnvViewState } from './session-env-model.ts'

/** 组件拿到的 props. */
export type SessionEnvViewProps =
  PropsRuntime<'conversation.view'>
  & InjectFace<SessionEnvViewFace>
  & {
    /** 本插件的文案. */
    t: Translate<ShellEnvLocaleKey>
  }

/**
 * 当前会话的临时 env 编辑器.
 * @param props - 快照, 动作与文案.
 */
export function SessionEnvView(props: SessionEnvViewProps): ReactNode {
  const { t } = props
  const state = props.useSessionEnv(snapshot => snapshot)
  const load = props.load
  useEffect(() => { load() }, [])
  return (
    <div className="dsh-lse-view">
      <p className="dsh-lse-view-hint">{t('viewEnvHint')}</p>
      {state.enabled ? null : <p className="dsh-lse-view-notice">{t('viewEnvDisabled')}</p>}
      <textarea
        id="dsh-load-shell-env-session-env"
        className="dsh-lse-textarea dsh-lse-view-textarea"
        value={state.draft}
        placeholder={t('viewEnvPlaceholder')}
        aria-invalid={state.parseError !== undefined}
        disabled={state.applying}
        onChange={(event) => { props.edit(event.target.value) }}
      />
      {state.parseError === undefined ? null : (
        <p className="dsh-lse-invalid">{t('viewEnvInvalid', { message: state.parseError })}</p>
      )}
      {state.requestError === undefined ? null : (
        <p className="dsh-lse-invalid">{t('viewEnvRequestFailed', { message: state.requestError })}</p>
      )}
      <div className="dsh-lse-view-actions">
        <Button
          variant="outline"
          size="sm"
          disabled={!canApply(state)}
          onClick={props.apply}
        >
          {state.applying ? t('viewEnvApplying') : t('viewEnvApply')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!state.dirty || state.applying}
          onClick={props.discard}
        >
          {t('viewEnvDiscard')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!canClear(state)}
          onClick={props.clear}
        >
          {t('viewEnvClear')}
        </Button>
      </div>
    </div>
  )
}

/** 草稿合法且有未应用改动时才能点应用. */
function canApply(state: SessionEnvViewState): boolean {
  return state.dirty && !state.applying && state.parseError === undefined
}

/** 已应用或草稿还有内容时才能清空. */
function canClear(state: SessionEnvViewState): boolean {
  return !state.applying && (state.applied !== '' || state.draft !== '')
}
