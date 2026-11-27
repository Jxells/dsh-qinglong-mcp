/**
 * dsh-qinglong-mcp — 青龙面板 MCP 接入（标准 dsh 插件形态）。
 *
 * 与旧版的区别：旧版只是把 @deepseek-ai/dsh-mcp-client 的一行配置写死在
 * cordis.patch.yml 里，改地址/密钥必须改包内文件。现在这一层是真正的 Cordis
 * 插件：它声明一份 schemastery Config（整体 volatile），dsh 的 Settings 会把
 * 这份 schema 自动投影成插件页面上的表单，写入落到 profile 的 cordis.patch.yml，
 * 改完即时生效——本插件监听 loader/volatile-update，重新向 ctx.mcpManager
 * 注册这台 MCP 服务器，manager 负责重建 mcp-client 实例。
 *
 * 依赖面只有一条：@deepseek-ai/schemastery（npm 上的官方包，作为普通依赖安装）。
 * MCP 连接本身交给宿主已挂载的 dsh-mcp-manager，所以这里不 import 任何 dsh 内部包，
 * 也就不会踩到「profile 里的插件解析不到 @deepseek-ai/*」的坑。
 *
 * @module dsh-qinglong-mcp
 */

import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

/** Loader 诊断与插件页面显示的插件名。 */
export const name = 'dsh-qinglong-mcp'

/** 需要宿主提供 MCP 管理器（Web profile 默认挂载）。 */
export const inject = ['mcpManager']

/** 随包分发的 MCP 服务器脚本，绝对路径，无需用户配置。 */
export const SERVER_SCRIPT = fileURLToPath(new URL('./server.mjs', import.meta.url))

/** 字段默认值：schema 默认与文档共用一份。 */
export const DEFAULTS = {
  enabled: true,
  serverName: 'qinglong',
  url: 'http://127.0.0.1:5700',
  clientId: '',
  clientSecret: '',
  envName: 'XM_ACCOUNTS_B64',
  nodePath: '',
  startupTimeoutMs: 30000,
  toolCallTimeoutMs: 60000,
}

/**
 * 插件配置。整体 volatile：任何字段改动都不重启 Host，只重新注册这台服务器。
 * clientSecret 标记 role('secret')，Settings 只回传「是否已设置」，不会把明文回读到浏览器。
 */
export const Config = z.object({
  enabled: z.boolean().default(DEFAULTS.enabled),
  serverName: z.string().default(DEFAULTS.serverName),
  url: z.string().default(DEFAULTS.url),
  clientId: z.string().default(DEFAULTS.clientId),
  clientSecret: z.string().role('secret').default(DEFAULTS.clientSecret),
  envName: z.string().default(DEFAULTS.envName),
  nodePath: z.string().default(DEFAULTS.nodePath),
  startupTimeoutMs: z.number().step(1).min(1).default(DEFAULTS.startupTimeoutMs),
  toolCallTimeoutMs: z.number().step(1).min(1).default(DEFAULTS.toolCallTimeoutMs),
}).default(DEFAULTS).volatile()

/**
 * 取出配置的普通对象形态。volatile schema 解析出来的是带 `get()` 的引用，
 * 普通对象也接受，便于测试与复用。
 * @param value - volatile 引用或已解析配置。
 * @returns 字段齐全的普通对象。
 */
export function resolvedOf(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get()
  return value ?? {}
}

/**
 * 把一份已解析的配置翻成 mcp-manager 的服务器条目。
 * @param config - volatile 引用或已解析配置。
 * @param execPath - 未配置 nodePath 时用于启动子进程的可执行文件。
 * @returns dsh-mcp-manager 的 stdio 条目。
 */
export function entryFor(config, execPath = process.execPath) {
  const settings = { ...DEFAULTS, ...resolvedOf(config) }
  // 空值不下发，避免青龙把空串当成非法凭据。
  const env = { QL_URL: settings.url, QL_ENV_NAME: settings.envName }
  if (settings.clientId !== '') env.QL_CLIENT_ID = settings.clientId
  if (settings.clientSecret !== '') env.QL_CLIENT_SECRET = settings.clientSecret
  return {
    transport: 'stdio',
    command: settings.nodePath !== '' ? settings.nodePath : execPath,
    args: [SERVER_SCRIPT],
    env,
    startupTimeoutMs: settings.startupTimeoutMs,
    toolCallTimeoutMs: settings.toolCallTimeoutMs,
  }
}

/**
 * 挂载插件：注册（或按设置重建）青龙 MCP 服务器。
 * @param ctx - 插件上下文，带 mcpManager。
 * @param config - volatile 配置引用。
 */
export function apply(ctx, config) {
  /** 当前注册的撤回函数；重建前先撤回旧注册，manager 会卸载旧实例再挂新的。 */
  let unregister

  const withdraw = () => {
    if (unregister === undefined) return
    const dispose = unregister
    unregister = undefined
    dispose()
  }

  const sync = () => {
    withdraw()
    const settings = { ...DEFAULTS, ...resolvedOf(config) }
    if (settings.enabled === false) return
    try {
      unregister = ctx.mcpManager.register(settings.serverName, entryFor(settings))
    } catch (error) {
      // 名字被占用、条目非法或 manager 已销毁：记一条告警，别把宿主拖垮。
      ctx.logger.warn('dsh-qinglong-mcp: 注册 MCP 服务器失败：%s', error instanceof Error ? error.message : String(error))
    }
  }

  ctx.effect(() => {
    sync()
    return withdraw
  }, 'dsh-qinglong-mcp: mcp server registration')

  // 设置里的任意字段改动（含 enabled 开关）都会走到这里。
  ctx.on('loader/volatile-update', () => { sync() })
}
