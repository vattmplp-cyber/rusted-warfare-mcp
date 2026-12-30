#!/usr/bin/env node
// DSH · 铁锈战争 MCP server
// 纯 stdio JSON-RPC（无第三方依赖），把探针接口、记录分析和维护脚本包成 MCP 工具。
//
// 注册示例（MCP 客户端配置）：
//   "rusted-warfare": {
//     "command": "node",
//     "args": ["D:/Game/rwpp-probe/mcp/server.mjs"]
//   }
import { execFile } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createHmac, timingSafeEqual } from 'node:crypto'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

// Executable scripts and static docs always come from this checked-out repository.
// RWPP_PROBE_ROOT only selects the data directory; it cannot redirect executed code.
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = process.env.RWPP_PROBE_ROOT || PROJECT_ROOT
const PROBE_PORT = Number(process.env.RWPP_PROBE_PORT || 17999)
if (!Number.isInteger(PROBE_PORT) || PROBE_PORT < 1024 || PROBE_PORT > 65535) {
  throw new Error('RWPP_PROBE_PORT must be an integer from 1024 to 65535')
}
// Deliberately fixed to IPv4 loopback: never permit a remote probe URL.
const PROBE = `http://127.0.0.1:${PROBE_PORT}`
const TOKEN_FILE = path.join(os.homedir(), '.rwpp-probe', 'probe.token')
const RECORDS = path.join(ROOT, 'records')
const TOOLS_DIR = path.join(PROJECT_ROOT, 'tools')
const NODE = process.execPath

const SERVER_INFO = { name: 'rusted-warfare', version: '1.0.0' }
const PROTOCOL = '2024-11-05'

// Tactical diffs are local to this MCP process and update only when requested.
// Screenshots are never polled or attached automatically.
let previousTactical = null
let cachedMapLayout = null

function readProbeToken() {
  let token
  try {
    const directoryStat = fs.lstatSync(path.dirname(TOKEN_FILE))
    const tokenStat = fs.lstatSync(TOKEN_FILE)
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory() ||
        tokenStat.isSymbolicLink() || !tokenStat.isFile()) return null
    if (process.platform !== 'win32' && (tokenStat.mode & 0o077) !== 0) return null
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  } catch {
    return null
  }
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null
}

async function probe(pathname, timeoutMs = 6000) {
  const token = readProbeToken()
  if (!token) {
    return { ok: false, error: `Probe token missing or invalid: ${TOKEN_FILE}. Start the game extension once to create it.` }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // Authenticate the probe itself first. A process that merely grabbed the
    // loopback port cannot forge this proof and never receives our shared key.
    const challengeResponse = await fetch(PROBE + '/challenge', { signal: controller.signal })
    if (!challengeResponse.ok) return { ok: false, error: `Probe challenge HTTP ${challengeResponse.status}` }
    const challenge = await challengeResponse.json()
    const nonce = challenge && challenge.nonce
    const serverProof = challenge && challenge.proof
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
        typeof serverProof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(serverProof)) {
      return { ok: false, error: 'Probe server authentication failed: malformed challenge' }
    }
    const expectedServerProof = createHmac('sha256', token).update(`server:${nonce}`).digest('base64url')
    if (!timingSafeEqual(Buffer.from(expectedServerProof), Buffer.from(serverProof))) {
      return { ok: false, error: 'Probe server authentication failed: invalid server proof' }
    }
    const clientProof = createHmac('sha256', token).update(`client:GET:${pathname}:${nonce}`).digest('base64url')
    const res = await fetch(PROBE + pathname, {
      headers: { 'X-Probe-Nonce': nonce, 'X-Probe-Proof': clientProof },
      signal: controller.signal,
    })
    const responseText = await res.text()
    if (!res.ok) return { ok: false, error: `Probe HTTP ${res.status}: ${responseText.slice(0, 300)}` }
    try {
      return { ok: true, data: JSON.parse(responseText) }
    } catch {
      return { ok: true, data: responseText }
    }
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) }
  } finally {
    clearTimeout(timer)
  }
}

function runNode(script, args = [], timeoutMs = 120000) {
  return new Promise((resolve) => {
    execFile(NODE, [script, ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error && typeof error.code === 'number' ? error.code : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      })
    })
  })
}

function runPowerShell(script, args = [], timeoutMs = 120000) {
  return new Promise((resolve) => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const argv = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, ...args]
    execFile(powershell, argv, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      })
    })
  })
}

// 侧栏面板几何（app 坐标，画面 ÷ 1.25；行距 53，由实测两点定出来）
const PANEL_LEFT_X = 1380
const PANEL_RIGHT_X = 1484
const PANEL_ROW0_Y = 264
const PANEL_ROW_STEP = 53

function panelSlot(index) {
  return {
    x: index % 2 === 0 ? PANEL_LEFT_X : PANEL_RIGHT_X,
    y: PANEL_ROW0_Y + Math.floor(index / 2) * PANEL_ROW_STEP,
  }
}

function textResult(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return { content: [{ type: 'text', text }] }
}

function errorResult(message) {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function finiteNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function makeTacticalMap(state, units, cellSize, mapInfo = null) {
  const mine = Array.isArray(units.mine) ? units.mine : []
  const hostile = Array.isArray(units.others) ? units.others : []
  const neutral = Array.isArray(units.neutral) ? units.neutral : []
  const entities = []
  const append = (items, allegiance) => {
    for (const item of items) {
      const x = finiteNumber(item.x)
      const y = finiteNumber(item.y)
      if (x === null || y === null) continue
      entities.push({
        id: item.eh === undefined || item.eh === null ? null : String(item.eh),
        type: String(item.type || 'unknown'),
        team: finiteNumber(item.team),
        allegiance,
        x,
        y,
        hp: finiteNumber(item.hp),
        maxHp: finiteNumber(item.maxHp),
        hpRatio: finiteNumber(item.hpRatio),
        dead: item.dead === true,
        maxAttackRange: finiteNumber(item.maxAttackRange),
        movementType: String(item.movementType || 'unknown'),
        isBuilder: item.isBuilder === true,
        inCameraViewport: item.inCameraViewport === true ? true : item.inCameraViewport === false ? false : null,
        target: item.target || null,
        ownerKnown: item.ownerKnown !== false,
      })
    }
  }
  append(mine, 'friendly')
  append(hostile, 'hostile')
  append(neutral, 'neutral')

  const layers = {
    friendly: { count: units.mineCount ?? mine.length, returned: mine.length, byType: {} },
    hostile: { count: units.otherCount ?? hostile.length, returned: hostile.length, byType: {}, byTeam: {} },
    neutral: { count: units.neutralCount ?? neutral.length, returned: neutral.length, byType: {} },
  }
  const cells = new Map()
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const entity of entities) {
    minX = Math.min(minX, entity.x); minY = Math.min(minY, entity.y)
    maxX = Math.max(maxX, entity.x); maxY = Math.max(maxY, entity.y)
    const layer = layers[entity.allegiance]
    layer.byType[entity.type] = (layer.byType[entity.type] || 0) + 1
    if (entity.allegiance === 'hostile' && entity.team !== null) {
      const teamKey = String(entity.team)
      layer.byTeam[teamKey] = (layer.byTeam[teamKey] || 0) + 1
    }
    const cx = Math.floor(entity.x / cellSize)
    const cy = Math.floor(entity.y / cellSize)
    const key = cx + ',' + cy
    let cell = cells.get(key)
    if (!cell) {
      cell = {
        cellX: cx,
        cellY: cy,
        worldRect: { left: cx * cellSize, top: cy * cellSize, right: (cx + 1) * cellSize, bottom: (cy + 1) * cellSize },
        friendly: { count: 0, byType: {} },
        hostile: { count: 0, byType: {} },
        neutral: { count: 0, byType: {} },
      }
      cells.set(key, cell)
    }
    const local = cell[entity.allegiance]
    local.count++
    local.byType[entity.type] = (local.byType[entity.type] || 0) + 1
  }

  const truncated = units.truncated || {}
  const session = String(state.map?.name || state.room?.displayMapName || 'unknown-map') +
    '|team=' + String(units.myTeam ?? state.eco?.team ?? 'unknown-team')
  const currentById = new Map(entities.filter(e => e.id !== null).map(e => [e.id, e]))
  const changes = []
  const baseline = !previousTactical || previousTactical.session !== session
  if (!baseline) {
    for (const [id, current] of currentById) {
      const old = previousTactical.byId.get(id)
      if (!old) {
        changes.push({ kind: 'appeared', id, type: current.type, team: current.team, allegiance: current.allegiance, at: { x: current.x, y: current.y }, hp: current.hp })
        continue
      }
      if (old.allegiance !== current.allegiance || old.team !== current.team) {
        changes.push({ kind: 'teamChanged', id, type: current.type, fromTeam: old.team, toTeam: current.team })
      }
      const dx = current.x - old.x
      const dy = current.y - old.y
      if (Math.hypot(dx, dy) >= 32) {
        changes.push({ kind: 'moved', id, type: current.type, team: current.team, from: { x: old.x, y: old.y }, to: { x: current.x, y: current.y }, distance: Math.round(Math.hypot(dx, dy)) })
      }
      if (old.hp !== null && current.hp !== null && old.hp !== current.hp) {
        changes.push({ kind: current.hp < old.hp ? 'damaged' : 'repaired', id, type: current.type, team: current.team, hpBefore: old.hp, hpAfter: current.hp, at: { x: current.x, y: current.y } })
      }
    }
    for (const [id, old] of previousTactical.byId) {
      if (currentById.has(id)) continue
      const mayBeTruncated = old.allegiance === 'friendly' ? truncated.mine :
        old.allegiance === 'hostile' ? truncated.others : truncated.neutral
      if (!mayBeTruncated) {
        changes.push({ kind: 'disappeared', id, type: old.type, team: old.team, allegiance: old.allegiance, lastKnownAt: { x: old.x, y: old.y } })
      }
    }
  }
  previousTactical = { session, byId: currentById }
  const changesReturned = changes.slice(0, 100)
  const observedBounds = entities.length ? { minX, minY, maxX, maxY, complete: false } : null
  const camera = Array.isArray(state.cam) ? { x: finiteNumber(state.cam[0]), y: finiteNumber(state.cam[1]), zoom: finiteNumber(state.zoom) } : null
  return {
    capturedAt: new Date().toISOString(),
    map: state.map || state.room || null,
    mapLayout: mapInfo && mapInfo.data ? mapInfo.data : null,
    mapLayoutError: mapInfo && mapInfo.error ? mapInfo.error : null,
    myTeam: units.myTeam ?? state.eco?.team ?? null,
    camera,
    coordinateSystem: { unit: 'world pixels', gridOrigin: { x: 0, y: 0 }, cellSize },
    observedBounds,
    totals: {
      friendly: units.mineCount ?? mine.length,
      hostile: units.otherCount ?? hostile.length,
      neutral: units.neutralCount ?? neutral.length,
      returnedEntities: entities.length,
      inCameraViewport: units.cameraViewportAvailable === false ? null :
        (units.cameraViewportUnitCount ?? entities.filter(entity => entity.inCameraViewport === true).length),
      cameraViewportObjects: units.cameraViewportObjectCount ?? null,
    },
    layers,
    grid: [...cells.values()].sort((a, b) => a.cellY - b.cellY || a.cellX - b.cellX),
    entities,
    changesSincePreviousCall: {
      baseline,
      detected: changes.length,
      returned: changesReturned,
      truncated: changes.length > changesReturned.length,
    },
    completeness: {
      mapDimensions: 'not exposed by the currently verified RWPP 1.6.2 probe API',
      terrainAndPassability: 'not decoded yet; grid cells describe observed entities, not land/water/pathing',
      fogOfWar: 'enemy object visibility is not verified by the current probe; treat hostile coordinates as unconfirmed until visually observed',
      cameraViewport: 'inCameraViewport only means the object is returned by World.getAllObjectOnScreen(); it is not proof of fog-of-war visibility',
      neutralObjects: 'only neutral objects represented by GameUnit in World.getAllObject() can be included',
      entityCap: 'up to 500 entities per allegiance are returned by the Java probe',
    },
  }
}

const TOOLS = [
  {
    name: 'rw_probe_ping',
    description: '探针是否在线（返回构建号、运行时长、记录文件名）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rw_state',
    description: '读取战局快照：是否局内、资金/收入、我方兵种构成、敌方分队伍、地图、UI 面板、选中明细、相机缩放。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rw_tactical_map',
    description: '读取结构化战场态势：友军/敌军/中立单位坐标、兵种构成、空间网格、相机信息，以及与上次查询相比的出现/消失/移动/受伤/修复变化。它是主要的数值态势工具；地图地形与敌方迷雾可见性会明确标为未验证。',
    inputSchema: {
      type: 'object',
      properties: {
        cellSize: { type: 'integer', minimum: 128, maximum: 2048, default: 512 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_screenshot',
    description: '按需获取当前 RWPP 游戏窗口的真实截图并作为 MCP image 返回。它是可选的视觉辅助，不会自动在每次状态查询时触发，也不会主动切换游戏窗口焦点。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rw_map_layout',
    description: '读取当前实际加载地图的 TMX 结构：地图边界和像素尺寸、Ground/Items/Units/Triggers 等图层、瓦片集及已嵌入的瓦片属性、触发器/对象坐标。传 layer="Ground" 与 includeGrid=true 时返回逐行 RLE GID 网格；不要把未知瓦片属性猜成通行性。',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'string', maxLength: 64 },
        includeGrid: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_units',
    description: '列出场上单位坐标。side=mine 只看我方，other 只看其他队伍，默认两边都给；neutral=1 时包含 team<0 的地图装饰（树等）。',
    inputSchema: {
      type: 'object',
      properties: {
        side: { type: 'string', enum: ['mine', 'other', 'all'] },
        neutral: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_panel',
    description: '读取当前选中单位的面板动作列表（名字 + 说明）。选中建筑后能拿到它的建造/升级/生产项。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rw_missions',
    description: '列出战役关卡（name / map / type）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rw_act',
    description: '对游戏执行一个动作。do 可选：move(x,y) / select(关键字) / credits(数值) / spawn(类型,x,y,数量，仅房主) / mission(关卡名) / startmatch / unpause / use(空实现) / build2(菜单序号,x,y 原生建造，需先 rw_buildmenu 缓存类型) / enqueue(面板动作名，建筑侧排产，含「升级 - T2」) / moveall(x,y 整队移动，走 Debug.moveAllUnitsOnTeam，带寻路)。',
    inputSchema: {
      type: 'object',
      properties: {
        do: { type: 'string', enum: ['move', 'select', 'credits', 'spawn', 'mission', 'startmatch', 'unpause', 'use', 'build2', 'enqueue', 'moveall'] },
        v: { type: 'string', maxLength: 160 },
      },
      required: ['do'],
      additionalProperties: false,
    },
  },
  {
    name: 'rw_buildmenu',
    description: '原生枚举建造菜单（units.e.b.a(list,tech)）：每项含 index/name/desc/price，不依赖分辨率和面板坐标。序号可交给 rw_act do=build2（build2 读最近一次本工具的缓存类型）。',
    inputSchema: {
      type: 'object',
      properties: {
        tech: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_records_tail',
    description: '读当前记录文件的最后 N 行（状态/事件/输入）。',
    inputSchema: {
      type: 'object',
      properties: { n: { type: 'number' } },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_records_list',
    description: '列出记录文件。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rw_summarize',
    description: '把记录压成摘要：规模、按键、点击（带世界坐标）、经济、战斗、UI 切换、选中变化。可选 since（epoch 毫秒）。',
    inputSchema: {
      type: 'object',
      properties: { since: { type: 'number' } },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_timeline',
    description: '把状态/事件/输入合并成一条时间线。参数 limit 控制行数（默认 80）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_panel_map',
    description: '把当前选中单位的面板动作换算成可点击的 app 坐标：每项给出 index/name/x/y。配合 rw_click 就能直接建造或生产。',
    inputSchema: {
      type: 'object',
      properties: {
        match: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rw_click',
    description: '在游戏窗口里发合成点击（app 坐标，画面 ÷ 1.25）。clicks 写法："x,y" 普通、"x,y,c" 按住 Ctrl（面板里一次排 10 个）、"x,y,r" 右键（移动/攻击），多项用分号连接。默认 gapMs=0（无额外点击间隔）；仅在游戏窗口未处于前台时才切换焦点。',
    inputSchema: {
      type: 'object',
      properties: {
        clicks: { type: 'string' },
        gapMs: { type: 'number', minimum: 0, maximum: 2000, default: 0 },
      },
      required: ['clicks'],
      additionalProperties: false,
    },
  },
  {
    name: 'rw_playbook',
    description: '读操作要点（真人可读的作战手册）。doc 可选：guide（画面操作指南）/ build（建造流程推导）/ mission1（第一关复盘）/ index（档案索引），默认给要点摘要 + 文档路径。',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string', enum: ['summary', 'guide', 'build', 'mission1', 'index'] },
      },
      additionalProperties: false,
    },
  },
]

async function callTool(name, args = {}) {
  switch (name) {
    case 'rw_probe_ping': {
      const r = await probe('/ping', 3000)
      if (!r.ok) return errorResult('探针没应答：' + r.error + '（游戏可能没启动）')
      return textResult(r.data)
    }
    case 'rw_state': {
      const r = await probe('/state')
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      return textResult(r.data)
    }
    case 'rw_tactical_map': {
      const cellSize = args.cellSize === undefined ? 512 : Number(args.cellSize)
      if (!Number.isInteger(cellSize) || cellSize < 128 || cellSize > 2048) {
        return errorResult('cellSize 必须是 128 到 2048 之间的整数（世界像素）')
      }
      const [state, units] = await Promise.all([
        probe('/state', 8000),
        probe('/units?side=all&neutral=1', 8000),
      ])
      if (!state.ok) return errorResult('无法读取战局状态：' + state.error)
      if (!units.ok) return errorResult('无法读取单位态势：' + units.error)
      const stateData = state.data || {}
      const mapName = String(stateData.map?.name || stateData.room?.displayMapName || '')
      if (mapName && (!cachedMapLayout || cachedMapLayout.mapName !== mapName)) {
        const map = await probe('/map', 15000)
        cachedMapLayout = map.ok ? { mapName, data: map.data } : { mapName, error: map.error }
      }
      const mapInfo = cachedMapLayout && cachedMapLayout.mapName === mapName ? cachedMapLayout : null
      return textResult(makeTacticalMap(stateData, units.data || {}, cellSize, mapInfo))
    }
    case 'rw_map_layout': {
      const layer = args.layer === undefined ? '' : args.layer
      const includeGrid = args.includeGrid === true
      if (typeof layer !== 'string' || layer.length > 64 || /[\r\n\0]/.test(layer)) {
        return errorResult('layer 必须是普通文本，最多 64 个字符')
      }
      if (includeGrid && !layer.trim()) {
        return errorResult('请求完整瓦片网格时必须指定 layer，例如 Ground')
      }
      const query = '/map?layer=' + encodeURIComponent(layer) + '&grid=' + (includeGrid ? '1' : '0')
      const r = await probe(query, 20000)
      if (!r.ok) return errorResult('无法读取地图结构：' + r.error)
      if (!r.data || r.data.ok !== true) return errorResult(String(r.data?.error || '地图结构不可用'))
      if (r.data.requestedLayerFound === false) return errorResult('地图中不存在图层：' + layer)
      return textResult(r.data)
    }
    case 'rw_screenshot': {
      if (process.platform !== 'win32') return errorResult('rw_screenshot 当前仅支持 Windows RWPP 桌面窗口')
      const script = path.join(TOOLS_DIR, 'capture_win.ps1')
      if (!fs.existsSync(script)) return errorResult('截图脚本不存在：' + script)
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rwpp-mcp-shot-'))
      const output = path.join(tempDir, 'rwpp-window.png')
      try {
        const result = await runPowerShell(script, ['-Out', output], 15000)
        if (!result.ok) return errorResult((result.stdout || '') + (result.stderr || '') || '截图进程失败')
        if ((result.stdout || '').includes('NO_RWPP_WINDOW')) return errorResult('找不到可见的 RWPP 游戏窗口')
        if ((result.stdout || '').includes('PRINTWINDOW_FAIL')) return errorResult('Windows PrintWindow 无法捕获游戏窗口；未切换焦点，也未改用可能截到其他窗口的桌面截图')
        if (!fs.existsSync(output)) return errorResult('截图脚本没有生成图像文件')
        const stat = fs.statSync(output)
        if (stat.size < 24 || stat.size > 12 * 1024 * 1024) return errorResult('截图大小异常：' + stat.size + ' bytes（允许 24 bytes 到 12 MiB）')
        const buffer = fs.readFileSync(output)
        const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        if (!buffer.subarray(0, 8).equals(signature)) return errorResult('截图不是有效 PNG 图像')
        const width = buffer.readUInt32BE(16)
        const height = buffer.readUInt32BE(20)
        return {
          content: [
            { type: 'text', text: 'RWPP client-area screenshot ' + width + 'x' + height + '. Captured on demand without intentionally changing window focus; use as supplementary visual context, not as the primary telemetry feed.' },
            { type: 'image', data: buffer.toString('base64'), mimeType: 'image/png' },
          ],
        }
      } finally {
        try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { }
      }
    }
    case 'rw_units': {
      const side = args.side || 'all'
      const neutral = args.neutral ? '1' : '0'
      const r = await probe(`/units?side=${encodeURIComponent(side)}&neutral=${neutral}`)
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      return textResult(r.data)
    }
    case 'rw_panel': {
      const r = await probe('/panel')
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      return textResult(r.data)
    }
    case 'rw_missions': {
      const r = await probe('/missions')
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      return textResult(r.data)
    }
    case 'rw_act': {
      const action = args.do
      const value = args.v === undefined ? '' : args.v
      const allowed = new Set(['move', 'select', 'credits', 'spawn', 'mission', 'startmatch', 'unpause', 'use', 'build2', 'enqueue', 'moveall'])
      if (typeof action !== 'string' || !allowed.has(action)) return errorResult('不支持的动作')
      if (typeof value !== 'string' || value.length > 160) return errorResult('v параметр має бути текстом до 160 символів')
      const parseCoords = (parts, offset = 0, exact = true) => {
        if ((exact && parts.length !== offset + 2) || parts.length < offset + 2) return false
        return parts.slice(offset, offset + 2).every((part) =>
          /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(part) &&
          Number.isFinite(Number(part)) && Math.abs(Number(part)) <= 100000)
      }
      if (action === 'credits' && (!/^\d{1,10}$/.test(value) || Number(value) > 1000000000)) {
        return errorResult('credits має бути цілим числом від 0 до 1 000 000 000')
      }
      if ((action === 'move' || action === 'moveall') && !parseCoords(value.split(','))) {
        return errorResult('координати мають бути двома скінченними числами в межах ±100000')
      }
      if (action === 'build2') {
        const parts = value.split(',')
        if (parts.length !== 3 || !/^\d{1,3}$/.test(parts[0]) || Number(parts[0]) > 200 || !parseCoords(parts, 1)) {
          return errorResult('build2 очікує index,x,y з обмеженими числовими значеннями')
        }
      }
      if (action === 'spawn') {
        const parts = value.split(',')
        if (parts.length !== 4 || !parts[0].trim() || parts[0].length > 64 || !parseCoords(parts, 1, false) ||
            !/^\d{1,2}$/.test(parts[3]) || Number(parts[3]) < 1 || Number(parts[3]) > 50) {
          return errorResult('spawn очікує unit,x,y,count; count дозволено від 1 до 50')
        }
      }
      if (['select', 'mission', 'use', 'enqueue'].includes(action) && (!value.trim() || value.length > 100)) {
        return errorResult(`${action} потребує непорожнього значення до 100 символів`)
      }
      if (['startmatch', 'unpause'].includes(action) && value !== '') return errorResult(`${action} не приймає v`)
      const q = `/act?do=${encodeURIComponent(action)}` + (value ? `&v=${encodeURIComponent(value)}` : '')
      const r = await probe(q, 10000)
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      return textResult(r.data)
    }
    case 'rw_buildmenu': {
      const tech = args.tech === undefined ? 0 : Number(args.tech)
      if (!Number.isInteger(tech) || tech < 0 || tech > 10) return errorResult('tech має бути цілим числом від 0 до 10')
      const r = await probe(`/buildmenu?tech=${tech}`, 8000)
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      const data = r.data || {}
      if (data.ok === false) return errorResult(String(data.error || '读取菜单失败'))
      return textResult(data)
    }
    case 'rw_records_tail': {
      const n = Math.max(1, Math.min(500, Number(args.n) || 40))
      const r = await probe(`/tail?n=${n}`)
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      return textResult(r.data)
    }
    case 'rw_records_list': {
      if (!fs.existsSync(RECORDS)) return textResult([])
      const files = fs.readdirSync(RECORDS)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => ({ file: f, size: fs.statSync(path.join(RECORDS, f)).size }))
        .sort((a, b) => b.file.localeCompare(a.file))
      return textResult(files)
    }
    case 'rw_summarize': {
      const extra = ['--dir', RECORDS]
      if (args.since) extra.push('--since', String(args.since))
      const r = await runNode(path.join(TOOLS_DIR, 'summarize.mjs'), extra)
      const out = (r.stdout || '') + (r.stderr ? '\n[stderr]\n' + r.stderr : '')
      return r.ok ? textResult(out) : errorResult(out || '分析脚本失败')
    }
    case 'rw_timeline': {
      const limit = String(Math.max(1, Math.min(500, Number(args.limit) || 80)))
      const r = await runNode(path.join(TOOLS_DIR, 'timeline.mjs'), [limit, '--dir', RECORDS])
      const out = (r.stdout || '') + (r.stderr ? '\n[stderr]\n' + r.stderr : '')
      return r.ok ? textResult(out) : errorResult(out || '分析脚本失败')
    }
    case 'rw_panel_map': {
      const r = await probe('/panel')
      if (!r.ok) return errorResult('探针没应答：' + r.error)
      const data = r.data || {}
      if (data.ok === false) return errorResult(String(data.error || '读不到面板'))
      const actions = Array.isArray(data.actions) ? data.actions : []
      const needle = (args.match || '').toLowerCase()
      const rows = actions.map((a, i) => {
        const slot = panelSlot(i)
        return {
          index: i,
          name: a.b || a.a || '',
          desc: String(a.a || '').slice(0, 60),
          x: slot.x,
          y: slot.y,
          click: `${slot.x},${slot.y}`,
          ctrlClick: `${slot.x},${slot.y},c`,
        }
      }).filter((row) => !needle || row.name.toLowerCase().includes(needle))
      return textResult({ unit: data.unit || null, count: actions.length, rows })
    }
    case 'rw_click': {
      if (typeof args.clicks !== 'string' || args.clicks.length > 1600) return errorResult('clicks має бути текстом до 1600 символів')
      const pairs = args.clicks.split(';')
      if (!pairs.length || pairs.length > 40 || pairs.some((pair) => !/^\d{1,5},\d{1,5}(?:,[cr])?$/.test(pair) ||
          Number(pair.split(',')[0]) > 16384 || Number(pair.split(',')[1]) > 16384)) {
        return errorResult('clicks містить некоректні координати або більше 40 натискань')
      }
      const script = path.join(TOOLS_DIR, 'click_seq.ps1')
      if (!fs.existsSync(script)) return errorResult('找不到点击脚本：' + script)
      const argv = ['-Clicks', args.clicks]
      if (args.gapMs !== undefined) {
        const gap = Number(args.gapMs)
        if (!Number.isInteger(gap) || gap < 0 || gap > 2000) return errorResult('gapMs має бути цілим числом від 0 до 2000')
        argv.push('-GapMs', String(gap))
      }
      const r = await runPowerShell(script, argv, 60000)
      const out = (r.stdout || '') + (r.stderr ? '\n[stderr]\n' + r.stderr : '')
      return r.ok ? textResult(out || '点击已发送') : errorResult(out || '点击失败')
    }
    case 'rw_playbook': {
      const DOCS = {
        guide: path.join(PROJECT_ROOT, '画面操作指南.md'),
        build: path.join(PROJECT_ROOT, '作战档案', '002-沙盒建造推导.md'),
        mission1: path.join(PROJECT_ROOT, '作战档案', '003-战役第一关-DividingRiver.md'),
        index: path.join(PROJECT_ROOT, '作战档案', 'README.md'),
      }
      const doc = args.doc || 'summary'
      if (doc !== 'summary') {
        const file = DOCS[doc]
        if (!file || !fs.existsSync(file)) return errorResult('没有这份文档：' + doc)
        return textResult(fs.readFileSync(file, 'utf8'))
      }
      const lines = [
        '# 铁锈战争 · 操作要点',
        '',
        '## 建造（走鼠标输入）',
        '1. 选中建造者 → 侧栏出现建造列表。',
        '2. 点建筑格 → 出现跟随鼠标的投影。',
        '3. 在目标点点一下 → 建造者自己走过去施工，完工后出现在 rw_units。',
        '4. 资源抽取器必须落资源坑，落位会自动吸附到最近的坑。',
        '坐标用 rw_panel_map 算，别手抄；点击用 rw_click。',
        '',
        '## 生产（走鼠标输入）',
        '- 选中陆军工厂/指挥中心，面板里点兵种。普通点击 = 1 台，Ctrl+点击 = 一次 10 台。',
        '- 一座工厂只有一个队列，多点几座陆军工厂才是真的提速。',
        '- 判据：格子后面出现 (n) 就说明排上了；队列满了再点不会有反应。',
        '',
        '## 指挥（走脚本）',
        '- rw_act do=select v=坦克 选中全军，再用 rw_click 的右键点地面下移动/攻击令。',
        '- /act?do=move 用的 e(float,float) 坐标语义和 rw_units 的世界坐标对不上，别用它指挥。',
        '',
        '## 陷阱',
        '- 游戏失焦或 ESC 菜单打开时画面冻结、点击无效；先点一下窗口或点「继续」。',
        '- 面板格子坐标不能跨面板复用，每次用 rw_panel_map 现算。',
        '- 已死单位仍能被 select 选中，面板会误导；先看 rw_state 的 own。',
        '- 敌方建造者会修建筑，火力不够就别在修复范围里磨。',
        '',
        '文档：',
        '- guide    画面操作指南（窗口校准、点击纪律）',
        '- build    建造流程推导（含坐标换算公式）',
        '- mission1 战役第一关复盘',
        '- index    作战档案索引',
      ]
      return textResult(lines.join('\n'))
    }
    default:
      return errorResult('未知工具：' + name)
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

rl.on('line', async (line) => {
  const raw = line.trim()
  if (!raw) return
  let msg
  try {
    msg = JSON.parse(raw)
  } catch {
    return
  }
  const { id, method, params } = msg || {}
  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      })
      return
    }
    if (method === 'notifications/initialized' || method === 'initialized') return
    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
      return
    }
    if (method === 'tools/call') {
      const name = params && params.name
      const args = (params && params.arguments) || {}
      const result = await callTool(name, args)
      send({ jsonrpc: '2.0', id, result })
      return
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: '未知方法：' + method } })
  } catch (error) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(error && error.message ? error.message : error) } })
  }
})

process.on('SIGINT', () => process.exit(0))
