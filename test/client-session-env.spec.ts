import { describe, expect, it, vi } from 'vitest'
import { createSessionEnvClient } from '../src/client/session-env-model.ts'

vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: (initial: unknown) => {
    let state = initial
    return {
      getSnapshot: () => state,
      set: (next: unknown) => { state = next },
      subscribe: () => () => {},
    }
  },
}))

/** 记一次 fetch 调用. */
interface FetchCall {
  url: string
  init: RequestInit | undefined
}

describe('createSessionEnvClient', () => {
  it('草稿按会话分开, 切走再回来还在; 应用成功后与 Host 对齐', async () => {
    const calls: FetchCall[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      const sessionId = new URL(url, 'http://dsh.local').searchParams.get('session')
        ?? (JSON.parse(String(init?.body ?? '{}')) as { sessionId?: string }).sessionId
      return {
        ok: true,
        json: async () => ({ sessionId, text: sessionId === 'a' ? 'A=1' : '', enabled: true }),
      }
    }))
    const client = createSessionEnvClient()
    const a = client.inject('a')
    const b = client.inject('b')
    a.edit('A=draft')
    b.edit('B=draft')
    expect(a.hooks.sessionEnv.getSnapshot().draft).toBe('A=draft')
    expect(b.hooks.sessionEnv.getSnapshot().draft).toBe('B=draft')
    expect(a.hooks.sessionEnv.getSnapshot().dirty).toBe(true)

    a.load()
    await vi.waitFor(() => { expect(a.hooks.sessionEnv.getSnapshot().loaded).toBe(true) })
    // 已有草稿不被 GET 覆盖.
    expect(a.hooks.sessionEnv.getSnapshot().draft).toBe('A=draft')
    expect(a.hooks.sessionEnv.getSnapshot().applied).toBe('A=1')

    a.discard()
    expect(a.hooks.sessionEnv.getSnapshot().draft).toBe('A=1')
    expect(a.hooks.sessionEnv.getSnapshot().dirty).toBe(false)

    a.edit('A=2')
    a.apply()
    await vi.waitFor(() => { expect(a.hooks.sessionEnv.getSnapshot().applying).toBe(false) })
    const put = calls.find(call => call.init?.method === 'PUT')
    expect(put).toBeDefined()
    expect(JSON.parse(String(put?.init?.body))).toEqual({ sessionId: 'a', text: 'A=2' })
    client.dispose()
    vi.unstubAllGlobals()
  })

  it('非法草稿不能应用, 清空会 PUT 空文本', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as { sessionId?: string, text?: string }
      return {
        ok: true,
        json: async () => ({ sessionId: body.sessionId ?? 'a', text: body.text ?? '', enabled: false }),
      }
    }))
    const client = createSessionEnvClient()
    const face = client.inject('a')
    face.edit('DSH_FOO=1')
    expect(face.hooks.sessionEnv.getSnapshot().parseError).toBeDefined()
    face.apply()
    expect(fetch).not.toHaveBeenCalled()
    face.clear()
    await vi.waitFor(() => { expect(face.hooks.sessionEnv.getSnapshot().applying).toBe(false) })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body))).toEqual({
      sessionId: 'a',
      text: '',
    })
    expect(face.hooks.sessionEnv.getSnapshot().enabled).toBe(false)
    client.dispose()
    vi.unstubAllGlobals()
  })
})
