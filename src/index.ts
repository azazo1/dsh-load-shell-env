/**
 * dsh-load-shell-env 的 Host 半区.
 *
 * 职责: 替换内置的 `bash-sandbox` 行 (`ctx.shell` 是单实现服务), 继承
 * `SandboxBashExecutor` 以保住 workspace-write / read-only 的文件边界与沙箱
 * 拒绝分类, 只在 `resolve()` 里把白名单快照与自定义 env 合并进 `spec.env`;
 * argv 仍然是 `bash -c <command>`, 命令文本一个字符都不改.
 *
 * 终端进程 (界面内置终端与 agent 的 terminal 工具) 不经过 `ctx.shell`, 所以另有一
 * 层: 加载期间包装 `ctx.subprocess.spawnTerminal`, 卸载时恢复, 详见 ./terminal-env.
 *
 * 环境读取本身发生在 Host 进程 (不受 workspace-write 约束), 默认关闭, 只在
 * user 打开开关时执行 user 自己的 shell 配置.
 * @module dsh-load-shell-env
 */

import type { Context } from '@deepseek-ai/cordis'
// 只取类型: 这一份声明把 `loader/volatile-update` 事件并进 Context 的 Events.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { SandboxBashExecutor } from '@deepseek-ai/dsh-bash-sandbox'
import type { ShellExecRequest, ShellExecSpec } from '@deepseek-ai/dsh-shell'
import { Config, validateShellEnvConfig, type ShellEnvConfig } from './config.ts'
import { PLUGIN_NAME } from './constants.ts'
import { readShellEnvConfig } from './read-config.ts'
import { mountShellEnvRoutes, type ShellEnvRouteHost } from './routes.ts'
import { SessionEnvStore, sessionIdFromEnv } from './session-env-store.ts'
import { ShellEnvStore } from './shell-env-store.ts'
import { installTerminalEnvHook, type TerminalEnvHook } from './terminal-env.ts'

export { Config, ShellEnvConfigError, validateShellEnvConfig } from './config.ts'
export type { ShellEnvConfig, StageConfig } from './config.ts'
export { PACKAGE_NAME, PLUGIN_NAME, REFRESH_PATH, SESSION_ENV_PATH, STATUS_PATH } from './constants.ts'
export type { ShellEnvStatus, ShellEnvPhase, ShellEnvFailure, ShellEnvTerminalStatus } from './shared/status.ts'
export type { SessionEnvDocument } from './shared/session-env.ts'
export type { ShellEnvReadConfig, ShellEnvStoreOptions, ShellEnvTrigger } from './shell-env-store.ts'
export { SessionEnvStore } from './session-env-store.ts'
export type { TerminalEnvHook, TerminalEnvSource } from './terminal-env.ts'

/** 插件模块名 (也是 Loader row id 去前缀后的写法). */
export const name = PLUGIN_NAME

/**
 * 环境同步与命令执行.
 *
 * 除了 `resolve()` 之外的行为都继承父类: 沙箱策略, 审批边界, 输出上限,
 * 后台进程管理一律不变.
 */
export class ShellEnvExecutor extends SandboxBashExecutor {
  static override inject = ['subprocess', 'sandbox', 'sandboxPolicy']

  // 自己定义 Config 会遮蔽父类继承来的 schema, 所以这里是 executor Config 的超集.
  static override Config = Config as unknown as typeof SandboxBashExecutor.Config

  /**
   * 环境快照的状态面: 路由与外部诊断都通过它读状态, 触发重读.
   * 读取本身是单飞的, 重复调用只会复用同一次.
   */
  readonly shellEnv: ShellEnvRouteHost

  private readonly store: ShellEnvStore

  /** 每个会话一份临时 env, 只活在内存. */
  readonly sessionEnv: SessionEnvStore

  /** 终端进程上的环境包装; 卸载插件时恢复 provider 的原方法. */
  private readonly terminalHook: TerminalEnvHook

  /**
   * @param ctx - 宿主插件上下文.
   * @param config - schema 解析后的活动配置 (父类只认识 executor 那六个旋钮).
   */
  constructor(ctx: Context, override readonly config: ShellEnvConfig) {
    super(ctx, config)
    this.store = new ShellEnvStore({
      readConfig: () => readShellEnvConfig(config),
      logger: {
        info: message => { ctx.logger.info(message) },
        warn: message => { ctx.logger.warn(message) },
      },
    })
    try {
      validateShellEnvConfig(config)
    } catch (error: unknown) {
      // 打开着却配错了就是显式失败; 关着的时候只告警, 免得一个坏值把 Host 启动
      // 拖挂, 让 user 连界面都进不去改它.
      if (config.enabled.get()) throw error
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger.warn(`dsh-load-shell-env: disabled with an unusable configuration, staying inert: ${message}`)
    }
    this.store.applyConfig(readShellEnvConfig(config))
    this.sessionEnv = new SessionEnvStore()
    // fork / subagent 创建时复制父会话当时已应用的文本; 没有 sessions 服务的组合
    // (例如最小 e2e) 里这个事件不会出现, 注入本身不受影响.
    watchSessionCreated(ctx, this.sessionEnv)
    // 终端 (界面内置终端与 agent 的 terminal 工具) 不走 ctx.shell, 只有包装 provider
    // 的 spawnTerminal 才能把注入层交给它们; 开关与注入层都在每次 spawn 时重读.
    this.terminalHook = installTerminalEnvHook(
      ctx.subprocess,
      {
        enabled: () => config.terminalEnv.get(),
        injection: sessionId => this.injectedFor(sessionId),
      },
      { warn: message => { ctx.logger.warn(message) } },
    )
    ctx.effect(() => () => { this.terminalHook.dispose() }, 'dsh-load-shell-env: terminal env hook')
    this.shellEnv = {
      status: () => ({
        ...this.store.status(),
        terminal: { enabled: config.terminalEnv.get(), hooked: this.terminalHook.hooked },
      }),
      refresh: () => this.store.refresh('manual'),
      sessionEnv: {
        enabled: () => config.enabled.get(),
        get: sessionId => this.sessionEnv.get(sessionId),
        apply: (sessionId, text) => { this.sessionEnv.set(sessionId, text) },
      },
    }
    // 配置保存走 volatile 更新 (不重挂载), 由 store 决定清空还是重读.
    ctx.on('loader/volatile-update', () => { this.syncConfig() })
    // webServer 是可选依赖: 没有它的组合 (headless 等) 里插件照常注入环境, 只是没有配置页路由.
    // connection 是路由的认证依赖: exact 路由会抢在 /api 前缀之前命中, 所以认证由
    // handler 惰性调用它的 requestRejection 补上; 等它 provide 之后再挂路由.
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      mountShellEnvRoutes(webCtx, this.shellEnv)
    })
  }

  /**
   * 把当前生效的注入层叠进解析后的 spec.
   *
   * 插件注入压过调用方显式传入的 `env`; `dshEnv` 仍然最高 (由 bash-local 的
   * spawnSpec 在更后面合并). 没有可注入的东西时原样返回父类结果.
   * @param request - 调用方的执行请求.
   * @returns 合并了环境层的执行规格.
   */
  override resolve(request: ShellExecRequest): ShellExecSpec {
    const spec = super.resolve(request)
    const injected = this.injectedFor(sessionIdFromEnv(request.dshEnv))
    if (Object.keys(injected).length === 0) return spec
    const env: Record<string, string | undefined> = { ...spec.env, ...injected }
    // tombstone (undefined) 由 subprocess seam 解释为"从子进程环境里删除该变量".
    return { ...spec, env: env as Record<string, string> }
  }

  /**
   * 当前要注入的层: 总开关关掉时为空; 打开时是全局注入叠上该会话的 overlay.
   * 没有会话 id 的调用 (测试, 非 agent 入口) 只拿到全局层.
   */
  private injectedFor(sessionId: string | undefined): Record<string, string | undefined> {
    if (!this.config.enabled.get()) return {}
    const global = this.store.injectedEnv()
    if (sessionId === undefined) return global
    const overlay = this.sessionEnv.entries(sessionId, this.store.expansionScope())
    if (Object.keys(overlay).length === 0) return global
    return { ...global, ...overlay }
  }

  /** 按最新配置同步一次: 关闭时清空, 打开时校验并重读. */
  private syncConfig(): void {
    if (!this.config.enabled.get()) {
      this.store.applyConfig(readShellEnvConfig(this.config))
      return
    }
    try {
      validateShellEnvConfig(this.config)
    } catch (error: unknown) {
      this.store.reportConfigError(error)
      return
    }
    this.store.applyConfig(readShellEnvConfig(this.config))
  }
}

/**
 * 监听会话创建, 把父会话当时已应用的临时 env 复制给子会话.
 *
 * 不把 `sessions` 写进 inject: 没有会话服务的组合里插件仍然要能当 `ctx.shell`.
 * 事件名来自 `@deepseek-ai/dsh-session`, 这里只用 header 上的两个字段, 不 import 那个包.
 */
function watchSessionCreated(ctx: Context, store: SessionEnvStore): void {
  type SessionCreated = { header: { id: string, parentSession?: string } }
  const host = ctx as Context & {
    on(event: 'session/created', listener: (session: SessionCreated) => void): () => void
  }
  host.on('session/created', (session) => {
    const parent = session.header.parentSession
    if (parent === undefined) return
    store.copyFrom(parent, session.header.id)
  })
}

export default ShellEnvExecutor
