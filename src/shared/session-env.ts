/**
 * 会话临时 env 的 HTTP 契约 (纯数据, 无 import).
 *
 * GET/PUT 都会返回 user 写过的源文本 (不是展开后的值). 这一层只活在 Host 内存,
 * 不落盘; 路由把文本交给编辑器, 所以和 status API 不同, 这里会回传值.
 * @module dsh-load-shell-env/shared/session-env
 */

/** 一条会话临时 env 的往返文档. */
export interface SessionEnvDocument {
  /** 这条 overlay 绑定的会话 id. */
  sessionId: string
  /** 已应用的 `.env` 源文本; 没有应用过就是空串. */
  text: string
  /** 插件总开关的当前值; tab 用来提示 "现在不会注入". */
  enabled: boolean
}
