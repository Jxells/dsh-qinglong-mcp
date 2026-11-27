# 青龙面板接入

把青龙面板的 Open API 包成 MCP 工具，让 Agent 直接读账号池，不必每次临时写脚本去拉 cookie。
连接参数（面板地址、Client ID/Secret、账号池变量名）全部在**插件设置**里维护，改完即时生效，不用改文件、不用重启。

## 提供的能力

| 工具 | 作用 | 是否含敏感数据 |
|---|---|---|
| `qinglong_accounts` | 列出账号池：uid、脱敏手机号、QQ、是否有代理、cookie 长度 | 否 |
| `qinglong_cookie` | 按 uid 或手机号取**一条完整 cookie**（可附带 proxy / ua） | 是 |
| `qinglong_envs` | 列出环境变量：名称、id、备注、启用状态、值长度 | 否 |
| `qinglong_env_get` | 取某个环境变量的原始值 | 是 |
| `qinglong_env_set` | 覆盖某个环境变量的值（按 id 更新） | 写入 |

对外工具名带服务器前缀：`mcp__qinglong__qinglong_accounts` 等，前缀里的 `qinglong` 就是设置里的「工具命名空间」（`serverName`）。

## 设置项

在 dsh 的 Settings → 插件 → 青龙面板接入 里改，写入落在 profile 的补丁层（`$DSH_HOME/profiles/<profile>/cordis.patch.yml`），命名空间是本插件的条目 id：`qinglong-mcp`。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉即撤回这台 MCP 服务器，工具随之下线 |
| `serverName` | `qinglong` | 工具命名空间，需匹配 `[A-Za-z0-9_-]{1,32}`，且全局唯一 |
| `url` | `http://127.0.0.1:5700` | 青龙面板地址，末尾斜杠会被去掉 |
| `clientId` | 空 | 青龙「应用管理」里的 Client ID |
| `clientSecret` | 空 | Client Secret。`role('secret')` 字段：界面只显示「已设置/未设置」，明文不会回读到浏览器 |
| `envName` | `XM_ACCOUNTS_B64` | 账号池所在的青龙环境变量名 |
| `nodePath` | 空 | 跑 `server.mjs` 的 node；留空用 Harness 自带的 node（`process.execPath`） |
| `startupTimeoutMs` | `30000` | 单次连接 + 首次工具同步的预算 |
| `toolCallTimeoutMs` | `60000` | 单次工具调用预算（青龙接口本身 20–30s 超时） |

改任意字段 → 宿主发 `loader/volatile-update` → 本插件撤回旧注册、用新参数重新 `register` → MCP 管理器卸载旧实例、挂新实例。整个过程不重启 Host。

## 凭据放在哪

`clientSecret` 由设置写入 profile 补丁层，是**明文 YAML**。想更干净，可以把该字段填成凭据模板 `${credential:qinglong.secret}`：MCP 管理器在启动子进程前展开模板，密钥留在 dsh 的凭据库里，条目本身不含明文。

## 账号池格式

`envName` 指向的环境变量支持两种形态：

- 明文 JSON 数组：`[{"uid":"...","cookie":"...","proxy":"..."}]`
- Base64（变量名以 `_B64` 结尾时自动解）：同样的 JSON 做 base64

## 数据来源

每次调用都**实时请求青龙**，不落盘、不缓存 cookie：

```
GET {url}/open/auth/token?client_id=...&client_secret=...
GET {url}/open/envs?searchValue={envName}
Authorization: Bearer <token>
```

token 在子进程内存里缓存 20 分钟。

## 故障排查

| 现象 | 先看这里 |
|---|---|
| 插件页面没有配置区 | profile 里是否挂载了 `dsh-mcp-manager`（Web profile 默认挂载）；插件条目是否处于启用状态 |
| 工具不在列表里 | Settings → MCP 服务器 页应能看到 `qinglong` 这台服务器及其状态；状态 `failed` 时看日志 `~/dsh.log` |
| `缺少 QL_CLIENT_ID / QL_CLIENT_SECRET` | 设置里的 Client ID/Secret 是否为空 |
| 端口/地址不通 | `curl -s "http://127.0.0.1:5700/open/auth/token?client_id=x&client_secret=y"` 看是否有 JSON 响应 |
