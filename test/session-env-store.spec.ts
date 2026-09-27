import { describe, expect, it } from 'vitest'
import { ShellEnvConfigError } from '../src/config.ts'
import { CustomEnvError } from '../src/custom-env.ts'
import { isSessionId, SessionEnvStore, sessionIdFromEnv } from '../src/session-env-store.ts'

describe('SessionEnvStore', () => {
  it('空文本表示去掉这一层, 非法文本不改已有条目', () => {
    const store = new SessionEnvStore()
    store.set('s1', 'MARK=from-session')
    expect(store.get('s1')).toBe('MARK=from-session')
    expect(() => store.set('s1', 'DSH_FOO=1')).toThrow(ShellEnvConfigError)
    expect(() => store.set('s1', 'NO_EQUALS')).toThrow(CustomEnvError)
    expect(store.get('s1')).toBe('MARK=from-session')
    store.set('s1', '')
    expect(store.get('s1')).toBe('')
    expect(store.entries('s1', {})).toEqual({})
  })

  it('展开叠在基底之上, 支持 $VAR 与 KEY= 删除', () => {
    const store = new SessionEnvStore()
    store.set('s1', 'PATH=$PATH:/session\nDROP=\nEXTRA=1')
    expect(store.entries('s1', { PATH: '/base', DROP: 'ambient', KEEP: 'yes' })).toEqual({
      PATH: '/base:/session',
      DROP: undefined,
      EXTRA: '1',
    })
  })

  it('copyFrom 只在子会话还没有自己的条目时复制父会话已应用文本', () => {
    const store = new SessionEnvStore()
    store.copyFrom('missing', 'child-empty')
    expect(store.get('child-empty')).toBe('')

    store.set('parent', 'MARK=parent')
    store.copyFrom('parent', 'child')
    expect(store.get('child')).toBe('MARK=parent')

    store.set('parent', 'MARK=parent-later')
    store.copyFrom('parent', 'child')
    expect(store.get('child')).toBe('MARK=parent')

    store.set('child', 'MARK=child')
    store.copyFrom('parent', 'child')
    expect(store.get('child')).toBe('MARK=child')
  })
})

describe('sessionIdFromEnv / isSessionId', () => {
  it('从 dshEnv 或终端 env 里取出非空 DSH_SESSION_ID', () => {
    expect(sessionIdFromEnv(undefined)).toBeUndefined()
    expect(sessionIdFromEnv({})).toBeUndefined()
    expect(sessionIdFromEnv({ DSH_SESSION_ID: '' })).toBeUndefined()
    expect(sessionIdFromEnv({ DSH_SESSION_ID: 'agent-1' })).toBe('agent-1')
  })

  it('拒绝空串, 过长和控制字符', () => {
    expect(isSessionId('agent-1')).toBe(true)
    expect(isSessionId('')).toBe(false)
    expect(isSessionId('a'.repeat(300))).toBe(false)
    expect(isSessionId('a\nb')).toBe(false)
  })
})
