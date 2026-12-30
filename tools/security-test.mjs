import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rwpp-mcp-security-'))
const token = 'A'.repeat(43)
const tokenDir = path.join(tempHome, '.rwpp-probe')
fs.mkdirSync(tokenDir, { recursive: true })
fs.writeFileSync(path.join(tokenDir, 'probe.token'), token, { mode: 0o600 })

let receivedAuth = null
let validProofCount = 0
let requestCount = 0
let challengeCount = 0
let spoofChallenge = false
let tamperTarget = false
let tacticalRevision = 0
const pendingChallenges = new Map()
const probe = createServer((req, res) => {
  if (req.url === '/challenge') {
    challengeCount += 1
    const nonce = randomBytes(32).toString('base64url')
    const proof = spoofChallenge
      ? 'B'.repeat(43)
      : createHmac('sha256', token).update('server:' + nonce).digest('base64url')
    pendingChallenges.set(nonce, Date.now() + 30000)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ nonce, proof }))
    return
  }
  const nonce = req.headers['x-probe-nonce']
  const proof = req.headers['x-probe-proof']
  const expiresAt = pendingChallenges.get(nonce)
  pendingChallenges.delete(nonce)
  const targetForProof = tamperTarget ? '/act?do=credits&v=999' : req.url
  const expected = typeof nonce === 'string'
    ? createHmac('sha256', token).update('client:GET:' + targetForProof + ':' + nonce).digest('base64url')
    : ''
  const validProof = Boolean(expiresAt && expiresAt >= Date.now() &&
    typeof proof === 'string' && Buffer.from(expected).length === Buffer.from(proof).length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(proof)))
  if (!validProof) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  validProofCount += 1
  requestCount += 1
  receivedAuth = req.headers.authorization || null
  res.writeHead(200, { 'content-type': 'application/json' })
  if (req.url === '/state') {
    res.end(JSON.stringify({ ok: true, map: { name: 'fixture-map' }, cam: [10, 20], zoom: 1, eco: { team: 1 } }))
  } else if (req.url.startsWith('/units?')) {
    res.end(JSON.stringify({
      ok: true,
      myTeam: 1,
      mineCount: 1,
      otherCount: 1,
      neutralCount: 1,
      truncated: { mine: false, others: false, neutral: false },
      cameraViewportAvailable: true,
      cameraViewportUnitCount: 2,
      cameraViewportObjectCount: 4,
      mine: [{ eh: 101, type: 'Builder', team: 1, x: 100, y: 100, hp: 80, maxHp: 100, hpRatio: 0.8, maxAttackRange: 0, movementType: 'LAND', isBuilder: true, inCameraViewport: true, ownerKnown: true }],
      others: [{ eh: 202, type: 'Tank', team: 2, x: tacticalRevision ? 900 : 840, y: 100, hp: tacticalRevision ? 60 : 100, maxHp: 100, hpRatio: tacticalRevision ? 0.6 : 1, maxAttackRange: 180, movementType: 'LAND', isBuilder: false, inCameraViewport: false, target: null, ownerKnown: true }],
      neutral: [{ eh: 303, type: 'Tree', team: -1, x: 400, y: 300, hp: 10, maxHp: 10, movementType: 'NONE', isBuilder: false, inCameraViewport: true, ownerKnown: false }]
    }))
  } else if (req.url.startsWith('/map')) {
    const parsed = new URL(req.url, 'http://127.0.0.1')
    const selected = parsed.searchParams.get('layer')
    const includeGrid = parsed.searchParams.get('grid') === '1'
    res.end(JSON.stringify({
      ok: true,
      map: { name: 'fixture-map', widthTiles: 2, heightTiles: 2, tileWidthPx: 20, tileHeightPx: 20, worldWidthPx: 40, worldHeightPx: 40 },
      fog: { mode: 'BasicFog', revealedMap: false },
      layers: [{ name: 'Ground', kind: 'tile', widthTiles: 2, heightTiles: 2, nonEmptyTileCount: 4, uniqueGids: 2 }],
      tilesets: [{ firstGid: 1, name: 'fixture-ground', source: null }],
      objectGroups: [],
      requestedLayer: selected,
      requestedLayerFound: !selected || selected === 'Ground',
      gridIncluded: includeGrid,
      selectedLayer: includeGrid ? { name: 'Ground', rowRuns: [[[1, 2]], [[2, 2]]] } : null
    }))
  } else {
    res.end(JSON.stringify({ ok: true, path: req.url }))
  }
})

function send(child, message) {
  child.stdin.write(JSON.stringify(message) + '\n')
}
async function waitForReply(replies, id, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const found = replies.find((item) => item.id === id)
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Timed out waiting for MCP response ' + id)
}

try {
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const port = probe.address().port
  const child = spawn(process.execPath, [path.join(repoRoot, 'mcp', 'server.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, HOME: tempHome, USERPROFILE: tempHome, RWPP_PROBE_PORT: String(port) },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const replies = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    for (;;) {
      const index = buffer.indexOf('\n')
      if (index < 0) break
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) replies.push(JSON.parse(line))
    }
  })
  try {
    send(child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'security-test', version: '1' } } })
    send(child, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    send(child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rw_probe_ping', arguments: {} } })
    send(child, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'rw_act', arguments: { do: 'spawn', v: 'tank,100,200,5' } } })
    send(child, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'rw_act', arguments: { do: '../../cmd', v: 'x' } } })
    send(child, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'rw_click', arguments: { clicks: '1,2;$(calc)' } } })

    const init = await waitForReply(replies, 1)
    const list = await waitForReply(replies, 2)
    const ping = await waitForReply(replies, 3)
    const validSpawn = await waitForReply(replies, 4)
    const invalidAction = await waitForReply(replies, 5)
    const invalidClick = await waitForReply(replies, 6)
    tamperTarget = true
    send(child, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'rw_probe_ping', arguments: {} } })
    const tamperedPath = await waitForReply(replies, 7)
    tamperTarget = false
    spoofChallenge = true
    send(child, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'rw_probe_ping', arguments: {} } })
    const spoofedServer = await waitForReply(replies, 8)
    spoofChallenge = false
    // The structured tactical tool combines trusted numeric telemetry.
    send(child, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'rw_tactical_map', arguments: {} } })
    const tacticalFirst = await waitForReply(replies, 10)
    const firstMap = JSON.parse(tacticalFirst.result.content[0].text)
    assert.equal(firstMap.changesSincePreviousCall.baseline, true)
    assert.equal(firstMap.layers.neutral.count, 1)
    assert.equal(firstMap.mapLayout.map.widthTiles, 2)
    assert.equal(firstMap.mapLayout.fog.mode, 'BasicFog')
    assert.ok(firstMap.grid.some((cell) => cell.hostile.count === 1))
    const tank = firstMap.entities.find((entity) => entity.id === '202')
    assert.equal(tank.maxHp, 100)
    assert.equal(tank.maxAttackRange, 180)
    assert.equal(tank.movementType, 'LAND')
    assert.equal(tank.inCameraViewport, false)
    assert.equal(firstMap.totals.inCameraViewport, 2)
    tacticalRevision = 1
    send(child, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'rw_tactical_map', arguments: {} } })
    const tacticalSecond = await waitForReply(replies, 11)
    const secondMap = JSON.parse(tacticalSecond.result.content[0].text)
    assert.equal(secondMap.changesSincePreviousCall.baseline, false)
    assert.ok(secondMap.changesSincePreviousCall.returned.some((event) => event.kind === 'moved'))
    assert.ok(secondMap.changesSincePreviousCall.returned.some((event) => event.kind === 'damaged'))

    // Full TMX tile grids are explicitly requested rather than attached to each tactical poll.
    send(child, { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'rw_map_layout', arguments: { layer: 'Ground', includeGrid: true } } })
    const mapGrid = await waitForReply(replies, 13)
    const parsedMapGrid = JSON.parse(mapGrid.result.content[0].text)
    assert.equal(parsedMapGrid.gridIncluded, true)
    assert.equal(parsedMapGrid.requestedLayer, 'Ground')
    assert.deepEqual(parsedMapGrid.selectedLayer.rowRuns, [[[1, 2]], [[2, 2]]])

    // Screenshot remains optional; generic Linux CI must fail safely before calling PowerShell.
    send(child, { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'rw_screenshot', arguments: {} } })
    const screenshotUnsupported = await waitForReply(replies, 12)
    assert.equal(screenshotUnsupported.result.isError, true)
    assert.ok(screenshotUnsupported.result.content[0].text.includes('Windows'))

    fs.unlinkSync(path.join(tokenDir, 'probe.token'))
    send(child, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'rw_probe_ping', arguments: {} } })
    const missingToken = await waitForReply(replies, 9)
    assert.equal(init.result.serverInfo.name, 'rusted-warfare')
    assert.ok(list.result.tools.some((tool) => tool.name === 'rw_act'))
    assert.ok(list.result.tools.some((tool) => tool.name === 'rw_tactical_map'))
    assert.ok(list.result.tools.some((tool) => tool.name === 'rw_map_layout'))
    assert.ok(list.result.tools.some((tool) => tool.name === 'rw_screenshot'))
    assert.ok(!list.result.tools.some((tool) => tool.name === 'rw_maintain'))
    assert.equal(receivedAuth, null, 'the raw token must never be sent over HTTP')
    assert.equal(validProofCount, 8, 'all probe calls must carry a valid HMAC proof')
    assert.equal(requestCount, 8, 'only authenticated probe calls may reach protected routes')
    assert.equal(ping.result.content[0].text.includes('"ok": true'), true)
    assert.equal(validSpawn.result.content[0].text.includes('/act?do=spawn'), true)
    assert.equal(invalidAction.result.isError, true)
    assert.equal(invalidClick.result.isError, true)
    assert.equal(tamperedPath.result.isError, true, 'a captured proof must not authorize a rewritten path')
    assert.equal(tamperedPath.result.content[0].text.includes('Probe HTTP 401'), true)
    assert.equal(spoofedServer.result.isError, true, 'a fake process on the loopback port must fail server authentication')
    assert.equal(spoofedServer.result.content[0].text.includes('invalid server proof'), true)
    assert.equal(missingToken.result.isError, true)
    assert.equal(missingToken.result.content[0].text.includes('Probe token missing'), true)
    assert.equal(challengeCount, 10, 'missing-token and screenshot calls must not initiate a handshake')
    assert.equal(requestCount, 8, 'missing-token calls must not reach the HTTP probe')
    process.stdout.write('Security and tactical-awareness smoke tests passed.\\n')

  } finally {
    child.kill()
  }
} finally {
  await new Promise((resolve) => probe.close(resolve))
  fs.rmSync(tempHome, { recursive: true, force: true })
}
