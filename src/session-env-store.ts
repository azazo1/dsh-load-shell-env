/**
 * 每个会话一份临时 env: 只活在 Host 内存, 不落盘.
 *
 * 文本语法与全局 customEnv 相同; 展开发生在注入时, 基底是继承环境 + 当时的全局
 * 注入层, 所以全局 customEnv 改了之后会话层会重新展开. fork / subagent 创建时
 * 把父会话当时已应用的文本复制过来, 之后各自独立.
 * @module dsh-load-shell-env/session-env-store
 */

import { assertCustomEnvNames } from './config.ts'
import { MAX_SESSION_ID_LENGTH } from './constants.ts'
import { applyCustomEnv, parseCustomEnv } from './custom-env.ts'

/**
 * 路由与注入共用的会话 id 校验: 非空, 有长度上限, 不含控制字符.
 * @param value - 待校验的值.
 */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_SESSION_ID_LENGTH
    && !/[\u0000-\u001f\u007f]/.test(value)
}

/**
 * 按会话 id 保存已应用的 `.env` 文本.
 */
export class SessionEnvStore {
  private readonly texts = new Map<string, string>()

  /**
   * 读已应用的源文本; 从未应用过返回空串.
   * @param sessionId - 会话 id.
   */
  get(sessionId: string): string {
    return this.texts.get(sessionId) ?? ''
  }

  /**
   * 应用一份文本. 空文本表示去掉这一层. 非法文本抛错, 不改动已有条目.
   * @param sessionId - 会话 id.
   * @param text - `.env` 风格源文本.
   */
  set(sessionId: string, text: string): void {
    if (text === '') {
      this.texts.delete(sessionId)
      return
    }
    assertCustomEnvNames('sessionEnv', text)
    this.texts.set(sessionId, text)
  }

  /**
   * 在子会话创建时复制父会话当时已应用的文本. 子会话已有自己的条目时不动;
   * 父会话没有应用过则子会话保持空白.
   * @param parentId - 父会话 id.
   * @param childId - 子会话 id.
   */
  copyFrom(parentId: string, childId: string): void {
    if (this.texts.has(childId)) return
    const text = this.texts.get(parentId)
    if (text === undefined || text === '') return
    this.texts.set(childId, text)
  }

  /**
   * 把该会话的 overlay 展开成注入条目. 没有文本时返回空对象.
   * @param sessionId - 会话 id.
   * @param base - 展开时看到的环境 (继承 + 全局注入层).
   */
  entries(
    sessionId: string,
    base: Readonly<Record<string, string | undefined>>,
  ): Record<string, string | undefined> {
    const text = this.texts.get(sessionId)
    if (text === undefined || text === '') return {}
    return applyCustomEnv(parseCustomEnv(text), base)
  }
}

/**
 * 从 bash 请求的 dshEnv 或终端 spec.env 里取出会话 id.
 * @param env - 可能带 `DSH_SESSION_ID` 的环境表.
 */
export function sessionIdFromEnv(
  env: { DSH_SESSION_ID?: string } | Readonly<Record<string, string>> | undefined,
): string | undefined {
  if (env === undefined) return undefined
  const value = env.DSH_SESSION_ID
  return value === undefined || value === '' ? undefined : value
}
