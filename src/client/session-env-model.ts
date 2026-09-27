/**
 * 会话临时 env 编辑器的暂存层.
 *
 * Host 只保存已应用的文本. 没点应用的草稿活在这个工厂创建的 Map 里: 切 tab /
 * 切会话再回来还在, 刷新页面则丢弃, 再打开时从 Host 拉已应用文本. 不落盘.
 * @module dsh-load-shell-env/client/session-env-model
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { REFRESH_HEADER, SESSION_ENV_PATH } from '../constants.ts'
import { envTextProblem } from '../custom-env.ts'
import type { SessionEnvDocument } from '../shared/session-env.ts'

/** 环境 tab 上看到的快照. */
export interface SessionEnvViewState {
  /** textarea 里的草稿. */
  draft: string
  /** Host 已应用的文本. */
  applied: string
  /** 插件总开关; 关掉时仍可编辑, 但不会注入. */
  enabled: boolean
  /** 是否已经从 Host 拉过一次. */
  loaded: boolean
  /** 草稿是否与已应用文本不同. */
  dirty: boolean
  /** 正在应用. */
  applying: boolean
  /** 正在从 Host 读取. */
  loading: boolean
  /** 语法问题; 有则不能应用. */
  parseError: string | undefined
  /** HTTP 失败. */
  requestError: string | undefined
}

/** 注册 conversation.view 时注入给组件的面. */
export interface SessionEnvViewFace {
  hooks: {
    /** 组件通过它读快照 (useSessionEnv). */
    sessionEnv: SnapshotStore<SessionEnvViewState>
  }
  /** 从 Host 拉已应用文本 (挂载时用). */
  load(): void
  /** 改草稿. */
  edit(text: string): void
  /** 把草稿应用到 Host. */
  apply(): void
  /** 草稿回到已应用文本. */
  discard(): void
  /** 应用空文本, 去掉这一层. */
  clear(): void
}

/** 一个会话的运行时状态, 不进 store 的那些. */
interface SessionRuntime {
  store: SnapshotStore<SessionEnvViewState>
  draft: string | undefined
  applied: string
  enabled: boolean
  loaded: boolean
  applying: boolean
  loading: boolean
  requestError: string | undefined
  loadInflight: Promise<void> | undefined
}

/**
 * 创建会话临时 env 的客户端. 每个 Client 插件实例一份, 按 sessionId 分草稿.
 */
export function createSessionEnvClient(): {
  inject(sessionId: string): SessionEnvViewFace
  dispose(): void
} {
  const sessions = new Map<string, SessionRuntime>()
  let disposed = false

  function runtimeOf(sessionId: string): SessionRuntime {
    const existing = sessions.get(sessionId)
    if (existing !== undefined) return existing
    const runtime: SessionRuntime = {
      store: createSnapshotStore(projectionOf({
        draft: '',
        applied: '',
        enabled: true,
        loaded: false,
        applying: false,
        loading: false,
        requestError: undefined,
      })),
      draft: undefined,
      applied: '',
      enabled: true,
      loaded: false,
      applying: false,
      loading: false,
      requestError: undefined,
      loadInflight: undefined,
    }
    sessions.set(sessionId, runtime)
    return runtime
  }

  function publish(runtime: SessionRuntime): void {
    const draft = runtime.draft ?? runtime.applied
    runtime.store.set(projectionOf({
      draft,
      applied: runtime.applied,
      enabled: runtime.enabled,
      loaded: runtime.loaded,
      applying: runtime.applying,
      loading: runtime.loading,
      requestError: runtime.requestError,
    }))
  }

  function load(sessionId: string): void {
    if (disposed) return
    const runtime = runtimeOf(sessionId)
    if (runtime.loading || runtime.applying) return
    runtime.loading = true
    runtime.requestError = undefined
    publish(runtime)
    runtime.loadInflight = fetchDocument(sessionId, { method: 'GET' })
      .then((document) => {
        if (disposed) return
        runtime.applied = document.text
        runtime.enabled = document.enabled
        runtime.loaded = true
        runtime.requestError = undefined
      })
      .catch((error: unknown) => {
        if (disposed) return
        runtime.requestError = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        runtime.loading = false
        runtime.loadInflight = undefined
        publish(runtime)
      })
  }

  function edit(sessionId: string, text: string): void {
    if (disposed) return
    const runtime = runtimeOf(sessionId)
    runtime.draft = text
    publish(runtime)
  }

  function apply(sessionId: string, text: string): void {
    if (disposed) return
    const runtime = runtimeOf(sessionId)
    if (runtime.applying) return
    if (envTextProblem(text) !== undefined) {
      publish(runtime)
      return
    }
    runtime.applying = true
    runtime.requestError = undefined
    publish(runtime)
    void fetchDocument(sessionId, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', [REFRESH_HEADER]: '1' },
      body: JSON.stringify({ sessionId, text }),
    }).then((document) => {
      if (disposed) return
      runtime.applied = document.text
      runtime.draft = document.text
      runtime.enabled = document.enabled
      runtime.loaded = true
      runtime.requestError = undefined
    }).catch((error: unknown) => {
      if (disposed) return
      runtime.requestError = error instanceof Error ? error.message : String(error)
    }).finally(() => {
      runtime.applying = false
      publish(runtime)
    })
  }

  return {
    inject(sessionId: string): SessionEnvViewFace {
      const runtime = runtimeOf(sessionId)
      return {
        hooks: { sessionEnv: runtime.store },
        load: () => { load(sessionId) },
        edit: (text) => { edit(sessionId, text) },
        apply: () => { apply(sessionId, runtime.draft ?? runtime.applied) },
        discard: () => {
          runtime.draft = runtime.applied
          publish(runtime)
        },
        clear: () => { apply(sessionId, '') },
      }
    },
    dispose() {
      disposed = true
      sessions.clear()
    },
  }
}

/** 把运行时字段收成组件快照. */
function projectionOf(input: {
  draft: string
  applied: string
  enabled: boolean
  loaded: boolean
  applying: boolean
  loading: boolean
  requestError: string | undefined
}): SessionEnvViewState {
  return {
    draft: input.draft,
    applied: input.applied,
    enabled: input.enabled,
    loaded: input.loaded,
    dirty: input.draft !== input.applied,
    applying: input.applying,
    loading: input.loading,
    parseError: envTextProblem(input.draft),
    requestError: input.requestError,
  }
}

/** 拉或写入一份文档; 非 2xx 时把响应体里的 error 提成消息. */
async function fetchDocument(sessionId: string, init: RequestInit): Promise<SessionEnvDocument> {
  const path = init.method === 'GET'
    ? `${SESSION_ENV_PATH}?session=${encodeURIComponent(sessionId)}`
    : SESSION_ENV_PATH
  const response = await fetch(path, init)
  const body = await response.json().catch(() => undefined) as unknown
  if (!response.ok) {
    const message = errorMessage(body) ?? `HTTP ${String(response.status)}`
    throw new Error(message)
  }
  if (!isDocument(body)) throw new Error('session env response is not usable')
  return body
}

/** 从失败响应里抽出 error 字段. */
function errorMessage(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const error = (body as Record<string, unknown>)['error']
  return typeof error === 'string' && error !== '' ? error : undefined
}

/** 窄化 HTTP 文档. */
function isDocument(body: unknown): body is SessionEnvDocument {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false
  const record = body as Record<string, unknown>
  return typeof record['sessionId'] === 'string'
    && typeof record['text'] === 'string'
    && typeof record['enabled'] === 'boolean'
}
