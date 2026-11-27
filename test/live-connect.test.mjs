/**
 * 真机连通性测试：把 `entryFor()` 生成的条目直接交给宿主的 dsh-mcp-client，
 * 断言 MCP 服务器真的连上、并且工具以 `mcp__<serverName>__*` 注册进来。
 *
 * 需要 dsh 的安装目录（profile 里的插件解析不到 @deepseek-ai/*，所以这里显式指路径）：
 *   DSH_INSTALL_DIR=~/.nvm/versions/node/v24.22.3/lib/node_modules/@deepseek-ai/dsh \
 *     node --test test/live-connect.test.mjs
 * 没设置该变量时整个测试跳过。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { Config, entryFor } from '../index.js'

const installDir = process.env.DSH_INSTALL_DIR
const at = (specifier) => pathToFileURL(join(installDir, 'node_modules', ...specifier.split('/'), 'lib', 'index.js')).href

test('真机：注册条目后能连上青龙并列出工具', { skip: installDir === undefined && '未设置 DSH_INSTALL_DIR' }, async (t) => {
  const { Context } = await import(at('@deepseek-ai/cordis'))
  const McpClient = await import(at('@deepseek-ai/dsh-mcp-client'))

  const names = []
  const ctx = new Context()
  ctx.provide('tools')
  ctx.set('tools', {
    register(definition) {
      names.push(definition.name)
      return () => {}
    },
  })

  const entry = entryFor(Config({
    url: process.env.QL_URL ?? 'http://127.0.0.1:5700',
    clientId: process.env.QL_CLIENT_ID ?? '',
    clientSecret: process.env.QL_CLIENT_SECRET ?? '',
  }))
  const fiber = ctx.plugin(McpClient, { ...entry, serverName: 'qinglong', failOnStartupError: true, expandTemplates: false })

  t.after(async () => { await fiber.dispose?.() })

  const deadline = Date.now() + 20_000
  while (names.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))

  assert.ok(names.length > 0, '没有从青龙 MCP 服务器收到任何工具')
  assert.ok(names.every((name) => name.startsWith('mcp__qinglong__')), `工具名不符合预期: ${names.slice(0, 3).join(', ')}`)
  assert.ok(names.includes('mcp__qinglong__qinglong_cookie'), `缺少 qinglong_cookie: ${names.join(', ')}`)
})
