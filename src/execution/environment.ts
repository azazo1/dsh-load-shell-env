import type { ShellExecSpec } from '@deepseek-ai/dsh-shell'
import type { ShellEnvConfig } from '../config.ts'
import { sessionIdFromEnv, type SessionEnvStore } from '../session-env-store.ts'
import type { ShellEnvStore } from '../shell-env-store.ts'
import type { TerminalEnvSource } from '../terminal-env.ts'

/** 每次解析命令或创建终端时取一次快照. 不修改调用方环境或已入队的任务. */
export class ExecutionEnvironment implements TerminalEnvSource {
  constructor(
    private readonly config: ShellEnvConfig,
    private readonly store: ShellEnvStore,
    private readonly sessions: SessionEnvStore,
  ) {}

  enabled(): boolean {
    return this.config.enabled.get() && this.config.terminalEnv.get()
  }

  injection(sessionId?: string): Record<string, string | undefined> {
    if (!this.config.enabled.get()) return {}
    const global = this.store.injectedEnv()
    if (!sessionId || !this.sessions.get(sessionId)) return global
    return { ...global, ...this.sessions.entries(sessionId, this.store.expansionScope()) }
  }

  command(spec: ShellExecSpec): ShellExecSpec {
    // 只信任 DSH 自己标记的会话, 不从调用方的普通 env 推断身份.
    const injected = this.injection(sessionIdFromEnv(spec.dshEnv))
    if (Object.keys(injected).length === 0) return spec
    // DSH 的 subprocess 接受 undefined 用于删除继承项, ShellExecSpec 的声明较窄.
    const env = { ...spec.env, ...injected } as Record<string, string>
    return { ...spec, env }
  }
}
