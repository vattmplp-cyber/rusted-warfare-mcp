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
  res.end(JSON.stringify({ ok: true, path: req.url }))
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
    fs.unlinkSync(path.join(tokenDir, 'probe.token'))
    send(child, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'rw_probe_ping', arguments: {} } })
    const missingToken = await waitForReply(replies, 9)
    assert.equal(init.result.serverInfo.name, 'rusted-warfare')
    assert.ok(list.result.tools.some((tool) => tool.name === 'rw_act'))
    assert.ok(!list.result.tools.some((tool) => tool.name === 'rw_maintain'))
    assert.equal(receivedAuth, null, 'the raw token must never be sent over HTTP')
    assert.equal(validProofCount, 2, 'valid requests must carry a valid HMAC bound to the exact method and path')
    assert.equal(requestCount, 2, 'only valid tool calls may reach the protected HTTP routes')
    assert.equal(ping.result.content[0].text.includes('"ok": true'), true)
    assert.equal(validSpawn.result.content[0].text.includes('/act?do=spawn'), true)
    assert.equal(invalidAction.result.isError, true)
    assert.equal(invalidClick.result.isError, true)
    assert.equal(tamperedPath.result.isError, true, 'a captured proof must not authorize a rewritten path')
    assert.equal(tamperedPath.result.content[0].text.includes('Probe HTTP 401'), true)
    assert.equal(spoofedServer.result.isError, true, 'a fake process on the loopback port must fail server authentication')
    assert.equal(spoofedServer.result.content[0].text.includes('invalid server proof'), true)
    assert.equal(requestCount, 2, 'invalid server proofs must not reach protected routes')
    assert.equal(missingToken.result.isError, true)
    assert.equal(missingToken.result.content[0].text.includes('Probe token missing'), true)
    assert.equal(challengeCount, 4, 'missing-token calls must not initiate a handshake')
    assert.equal(requestCount, 2, 'missing-token calls must not reach the HTTP probe')
    process.stdout.write('Security smoke tests passed.\n')
  } finally {
    child.kill()
  }
} finally {
  await new Promise((resolve) => probe.close(resolve))
  fs.rmSync(tempHome, { recursive: true, force: true })
}
