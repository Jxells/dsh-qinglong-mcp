/**
 * 插件逻辑测试：配置 → mcp-manager 条目映射，以及注册/撤回时序。
 * 用一个假的 ctx 顶替宿主，不启动真的 MCP 连接。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, DEFAULTS, SERVER_SCRIPT, apply, entryFor, resolvedOf } from '../index.js'

/** 造一个只实现本插件用到的那几个 API 的宿主。 */
function stubHost() {
  const effects = []
  const handlers = new Map()
  const registered = []
  return {
    registered,
    ctx: {
      logger: { warn() {}, info() {}, debug() {} },
      effect(fn) {
        effects.push(fn())
        return () => {}
      },
      on(event, fn) {
        const list = handlers.get(event) ?? []
        list.push(fn)
        handlers.set(event, list)
      },
      mcpManager: {
        register(name, entry) {
          const record = { name, entry, active: true }
          registered.push(record)
          return () => { record.active = false }
        },
      },
    },
    fire(event) {
      for (const fn of handlers.get(event) ?? []) fn()
    },
    disposeAll() {
      for (const dispose of effects) dispose?.()
    },
  }
}

/** 可变的 volatile 配置引用，模拟 loader 就地提交后的 config.get()。 */
function configRef(values = {}) {
  const state = { ...DEFAULTS, ...values }
  return {
    get: () => ({ ...state }),
    set(patch) { Object.assign(state, patch) },
  }
}

test('schema 默认值齐全', () => {
  const resolved = resolvedOf(Config({}))
  for (const key of Object.keys(DEFAULTS)) assert.ok(key in resolved, `缺少默认值: ${key}`)
  assert.equal(resolved.serverName, 'qinglong')
  assert.equal(resolved.url, 'http://127.0.0.1:5700')
  assert.equal(resolved.envName, 'XM_ACCOUNTS_B64')
})

test('schema 接受覆盖值', () => {
  const resolved = resolvedOf(Config({ url: 'http://127.0.0.1:6000', serverName: 'ql' }))
  assert.equal(resolved.url, 'http://127.0.0.1:6000')
  assert.equal(resolved.serverName, 'ql')
})

test('默认条目不写死路径，secret 为空时不下发', () => {
  const entry = entryFor(Config({}), '/usr/bin/node')
  assert.equal(entry.transport, 'stdio')
  assert.equal(entry.command, '/usr/bin/node')
  assert.deepEqual(entry.args, [SERVER_SCRIPT])
  assert.ok(SERVER_SCRIPT.endsWith('server.mjs'))
  assert.equal(entry.env.QL_URL, 'http://127.0.0.1:5700')
  assert.equal(entry.env.QL_ENV_NAME, 'XM_ACCOUNTS_B64')
  assert.ok(!('QL_CLIENT_SECRET' in entry.env))
  assert.equal(entry.startupTimeoutMs, 30000)
  assert.equal(entry.toolCallTimeoutMs, 60000)
})

test('自定义配置完整映射到子进程 env', () => {
  const entry = entryFor(Config({
    url: 'http://10.0.0.5:5700',
    clientId: 'cid',
    clientSecret: 'sec',
    envName: 'MY_POOL',
    nodePath: '/opt/node/bin/node',
    startupTimeoutMs: 5000,
  }))
  assert.equal(entry.command, '/opt/node/bin/node')
  assert.deepEqual(entry.env, {
    QL_URL: 'http://10.0.0.5:5700',
    QL_ENV_NAME: 'MY_POOL',
    QL_CLIENT_ID: 'cid',
    QL_CLIENT_SECRET: 'sec',
  })
  assert.equal(entry.startupTimeoutMs, 5000)
})

test('apply 注册一台服务器，撤回后消失', () => {
  const host = stubHost()
  apply(host.ctx, configRef())
  assert.equal(host.registered.length, 1)
  assert.equal(host.registered[0].name, 'qinglong')
  assert.equal(host.registered[0].active, true)
  host.disposeAll()
  assert.equal(host.registered[0].active, false)
})

test('enabled=false 时不注册', () => {
  const host = stubHost()
  apply(host.ctx, configRef({ enabled: false }))
  assert.equal(host.registered.length, 0)
})

test('volatile 更新后重建注册，且命名空间跟着改', () => {
  const host = stubHost()
  const config = configRef()
  apply(host.ctx, config)
  config.set({ url: 'http://127.0.0.1:5800', serverName: 'ql2' })
  host.fire('loader/volatile-update')
  assert.equal(host.registered.length, 2)
  assert.equal(host.registered[0].active, false, '旧注册应被撤回')
  assert.equal(host.registered[1].active, true)
  assert.equal(host.registered[1].name, 'ql2')
  assert.equal(host.registered[1].entry.env.QL_URL, 'http://127.0.0.1:5800')
})

test('关掉再打开能重新挂上', () => {
  const host = stubHost()
  const config = configRef()
  apply(host.ctx, config)
  config.set({ enabled: false })
  host.fire('loader/volatile-update')
  assert.equal(host.registered[0].active, false)
  config.set({ enabled: true })
  host.fire('loader/volatile-update')
  assert.equal(host.registered.length, 2)
  assert.equal(host.registered[1].active, true)
})

test('注册失败只告警，不抛给宿主', () => {
  const host = stubHost()
  host.ctx.mcpManager.register = () => { throw new Error('名字被占用') }
  assert.doesNotThrow(() => apply(host.ctx, configRef()))
})
