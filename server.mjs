#!/usr/bin/env node
/**
 * 青龙面板 MCP 服务器（stdio）
 *
 * 只做一件事：把青龙 Open API 包成 MCP 工具，让 Agent 能直接读账号池。
 * 最常用的是 qinglong_cookie —— 按 uid / 手机号取一条完整 cookie。
 *
 * stdout 只允许输出 JSON-RPC，日志一律走 stderr。
 */
import { createInterface } from "node:readline";

const QL_URL = (process.env.QL_URL || "http://127.0.0.1:5700").replace(/\/+$/, "");
const QL_ID = process.env.QL_CLIENT_ID || "";
const QL_SECRET = process.env.QL_CLIENT_SECRET || "";
const ENV_NAME = process.env.QL_ENV_NAME || "XM_ACCOUNTS_B64";
const SERVER_NAME = "qinglong";
const SERVER_VERSION = "1.0.0";

function logErr(...a) {
  try {
    process.stderr.write("[qinglong-mcp] " + a.map(String).join(" ") + "\n");
  } catch {}
}

/* ------------------------------------------------------------------ 青龙 API */

let _tok = { value: "", at: 0 };
const TOKEN_TTL_MS = 20 * 60 * 1000;

async function token() {
  if (QL_ID === "" || QL_SECRET === "") {
    throw new Error("缺少 QL_CLIENT_ID / QL_CLIENT_SECRET（在插件 config.env 里配置）");
  }
  if (_tok.value && Date.now() - _tok.at < TOKEN_TTL_MS) return _tok.value;
  const url = `${QL_URL}/open/auth/token?client_id=${encodeURIComponent(QL_ID)}&client_secret=${encodeURIComponent(QL_SECRET)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`青龙 token 接口返回非 JSON（HTTP ${r.status}）：${text.slice(0, 200)}`);
  }
  const t = j?.data?.token;
  if (!t) throw new Error(`青龙 token 获取失败：${JSON.stringify(j).slice(0, 300)}`);
  _tok = { value: t, at: Date.now() };
  return t;
}

async function ql(method, path, body) {
  const t = await token();
  const init = {
    method,
    headers: { Authorization: "Bearer " + t },
    signal: AbortSignal.timeout(30000),
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const r = await fetch(QL_URL + path, init);
  const text = await r.text();
  let j;
  try {
    j = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`青龙 ${path} 返回非 JSON（HTTP ${r.status}）：${text.slice(0, 200)}`);
  }
  if (j && typeof j === "object" && j.code !== undefined && j.code !== 200) {
    throw new Error(`青龙 ${path} 失败 code=${j.code}：${String(j.message || "").slice(0, 200)}`);
  }
  return j;
}

/* ------------------------------------------------------------------ 业务层 */

function maskPhone(p) {
  const s = String(p || "").trim();
  if (s.length >= 7) return s.slice(0, 3) + "****" + s.slice(-4);
  return s;
}

/** 备注形如 手机号@uid@QQ号 */
function parseRemarks(remarks) {
  const s = String(remarks || "").trim();
  if (!s) return { phone: "", qq: "" };
  const parts = s.split("@");
  const phone = parts[0] || "";
  const qq = parts.length > 1 && /^\d+$/.test(parts[parts.length - 1]) ? parts[parts.length - 1] : "";
  return { phone, qq };
}

function parseCookie(ck) {
  const s = String(ck || "");
  const uid = (s.match(/1&_token=(\d+)&/) || [])[1] || "";
  const dev = (s.match(/1&_device=android&([^&]+)&/) || [])[1] || "";
  return { uid, device: dev };
}

/** 把一条青龙 env 的值解析成账号数组；兼容明文 JSON 和 base64(JSON) */
function parseAccounts(raw) {
  const txt = String(raw || "").trim();
  if (!txt) return [];
  const tryJson = (s) => {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [v];
  };
  if (txt.startsWith("[") || txt.startsWith("{")) return tryJson(txt);
  const b64 = Buffer.from(txt.replace(/\s+/g, ""), "base64").toString("utf8");
  return tryJson(b64);
}

async function loadEnvs(searchValue) {
  const q = searchValue ? `?searchValue=${encodeURIComponent(searchValue)}` : "";
  const j = await ql("GET", `/open/envs${q}`);
  return Array.isArray(j?.data) ? j.data : [];
}

function collectAccounts(envs) {
  const out = [];
  for (const e of envs) {
    if (e?.name !== ENV_NAME && !/XM_ACCOUNTS|ACCOUNTS_B64/i.test(String(e?.name || ""))) continue;
    let arr = [];
    try {
      arr = parseAccounts(e.value);
    } catch (err) {
      out.push({ _parseError: String(err).slice(0, 150), envId: e.id, envName: e.name, remarks: e.remarks || "" });
      continue;
    }
    for (const a of arr) {
      if (!a || typeof a !== "object") continue;
      const ck = String(a.cookie || "");
      const pk = parseCookie(ck);
      const rm = parseRemarks(e.remarks);
      out.push({
        envId: e.id,
        envName: e.name,
        envRemarks: e.remarks || "",
        uid: String(a.uid || pk.uid || ""),
        phone: rm.phone,
        qq: rm.qq,
        device: pk.device,
        cookieLen: ck.length,
        hasProxy: Boolean(a.proxy),
        proxyHint: a.proxy ? String(a.proxy).replace(/\/\/([^:@/]+):([^@/]+)@/, "//$1:***@") : "",
        ua: a.ua || "",
        appVer: a.app_ver || "",
      });
    }
  }
  return out;
}

/** 按 uid 或手机号找一条账号（uid 优先，其次手机号后缀） */
function findOne(list, key) {
  const k = String(key || "").trim();
  if (!k) return null;
  const byUid = list.find((x) => x.uid === k);
  if (byUid) return byUid;
  const digits = k.replace(/\D/g, "");
  if (!digits) return null;
  return (
    list.find((x) => x.phone === digits) ||
    list.find((x) => x.phone.endsWith(digits)) ||
    list.find((x) => x.uid === digits) ||
    null
  );
}

/* ------------------------------------------------------------------ 工具定义 */

const TOOLS = [
  {
    name: "qinglong_accounts",
    description:
      "列出青龙环境变量里的账号池。返回 uid、脱敏手机号、QQ、是否有代理、cookie 长度，不含 cookie 本身。用于先看清有哪些号。",
    inputSchema: {
      type: "object",
      properties: {
        envName: { type: "string", description: "环境变量名，默认 XM_ACCOUNTS_B64" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "qinglong_cookie",
    description:
      "按 uid 或手机号取一条完整 cookie。每次都实时请求青龙，不使用任何本地缓存。",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "uid（精确匹配）或手机号（支持后几位），必填" },
        envName: { type: "string", description: "环境变量名，默认 XM_ACCOUNTS_B64" },
        includeProxy: { type: "boolean", description: "是否一并返回该账号的 proxy 字段，默认 false" },
        includeUA: { type: "boolean", description: "是否一并返回 ua / app_ver，默认 false" },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "qinglong_envs",
    description: "列出青龙环境变量（名称、id、备注、是否启用），不含值。",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "按名称搜索，留空列出全部" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "qinglong_env_get",
    description: "按环境变量名取原始值（会返回完整内容，可能含 cookie，注意不要外传）。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "环境变量名，如 XM_ACCOUNTS_B64" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "qinglong_env_set",
    description:
      "覆盖某个环境变量的值（写操作，按 id 更新）。改账号池前建议先用 qinglong_env_get 备份原值。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "环境变量名" },
        value: { type: "string", description: "新的完整值" },
        remarks: { type: "string", description: "可选，同时更新备注" },
      },
      required: ["name", "value"],
      additionalProperties: false,
    },
  },
];

/* ------------------------------------------------------------------ 工具实现 */

async function callTool(name, args) {
  const envName = args?.envName || ENV_NAME;

  if (name === "qinglong_accounts") {
    const envs = await loadEnvs(envName);
    const list = collectAccounts(envs);
    return {
      count: list.length,
      accounts: list.map((a) => ({
        uid: a.uid,
        phone: maskPhone(a.phone),
        qq: a.qq,
        hasProxy: a.hasProxy,
        cookieLen: a.cookieLen,
        ...(a._parseError ? { parseError: a._parseError } : {}),
      })),
    };
  }

  if (name === "qinglong_cookie") {
    const envs = await loadEnvs(envName);
    const list = collectAccounts(envs);
    const hit = findOne(list, args?.key);
    if (!hit) {
      return {
        found: false,
        hint: `没找到 ${args?.key}；可用 uid 或手机号后几位。当前池里共 ${list.length} 个号`,
        candidates: list.map((a) => ({ uid: a.uid, phone: maskPhone(a.phone) })),
      };
    }
    // 重新取一次原始数组，拿那条完整 cookie
    const env = envs.find((e) => e.id === hit.envId);
    const arr = parseAccounts(env.value);
    const raw = arr.find((a) => String(a.uid || "") === hit.uid) || {};
    const out = {
      found: true,
      uid: hit.uid,
      phone: maskPhone(hit.phone),
      qq: hit.qq,
      cookie: String(raw.cookie || ""),
      cookieLen: hit.cookieLen,
    };
    if (args?.includeProxy) out.proxy = String(raw.proxy || "");
    if (args?.includeUA) {
      out.ua = hit.ua;
      out.appVer = hit.appVer;
    }
    return out;
  }

  if (name === "qinglong_envs") {
    const envs = await loadEnvs(args?.search || "");
    return {
      count: envs.length,
      envs: envs.map((e) => ({
        id: e.id,
        name: e.name,
        remarks: e.remarks || "",
        status: e.status,
        valueLen: String(e.value || "").length,
      })),
    };
  }

  if (name === "qinglong_env_get") {
    const envs = await loadEnvs(args?.name || "");
    const hit = envs.find((e) => e.name === args?.name);
    if (!hit) return { found: false, hint: `没有名为 ${args?.name} 的环境变量` };
    return { found: true, id: hit.id, name: hit.name, remarks: hit.remarks || "", value: hit.value };
  }

  if (name === "qinglong_env_set") {
    const envs = await loadEnvs(args?.name || "");
    const hit = envs.find((e) => e.name === args?.name);
    if (!hit) return { ok: false, hint: `没有名为 ${args?.name} 的环境变量，无法更新` };
    const body = { id: hit.id, name: hit.name, value: args.value };
    if (typeof args?.remarks === "string") body.remarks = args.remarks;
    await ql("PUT", "/open/envs", body);
    const after = await loadEnvs(args?.name || "");
    const now = after.find((e) => e.id === hit.id);
    return {
      ok: true,
      id: hit.id,
      name: hit.name,
      newLen: String(now?.value || "").length,
      note: "青龙里同名环境变量若有多条，这里只更新了第一条（按 id）",
    };
  }

  throw new Error(`未知工具：${name}`);
}

/* ------------------------------------------------------------------ MCP 传输 */

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments || {};
      try {
        const data = await callTool(name, args);
        return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
      } catch (e) {
        return {
          content: [{ type: "text", text: `调用 ${name} 失败：${String(e?.message || e)}` }],
          isError: true,
        };
      }
    }
    case "resources/list":
      return { resources: [] };
    case "resources/templates/list":
      return { resourceTemplates: [] };
    case "prompts/list":
      return { prompts: [] };
    default: {
      const err = new Error(`未实现的方法：${method}`);
      err.code = -32601;
      throw err;
    }
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

let pending = 0;
let closed = false;

function maybeExit() {
  if (closed && pending === 0) process.exit(0);
}

rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    logErr("收到非 JSON 行，忽略");
    return;
  }
  // 通知（无 id）不回包
  if (msg.id === undefined || msg.id === null) return;
  pending += 1;
  handle(msg.method, msg.params)
    .then((result) => send({ jsonrpc: "2.0", id: msg.id, result }))
    .catch((e) => {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: e?.code || -32603, message: String(e?.message || e) },
      });
    })
    .finally(() => {
      pending -= 1;
      maybeExit();
    });
});

rl.on("close", () => {
  closed = true;
  maybeExit();
});
logErr(`started, QL_URL=${QL_URL}, env=${ENV_NAME}, credentials=${QL_ID ? "set" : "MISSING"}`);
