// @vitest-environment node
/** Who is calling, for the failure limits: never a header the caller can set, unless a proxy is named that sets it. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHub } from '../app.ts'
import { FsStorage } from '../storage.ts'
import { clientIp } from '../http-util.ts'

const KEY = 'client-ip-key-123456'
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dawlab-ip-'))
let server: http.Server
let base = ''

beforeAll(async () => {
  delete process.env.CLIENT_IP_HEADER
  server = http.createServer(createHub({ storage: new FsStorage(dataDir), createKey: KEY }))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server?.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

const req = (headers: Record<string, string | string[]>, remoteAddress = '10.0.0.5') =>
  ({ headers, socket: { remoteAddress } }) as unknown as http.IncomingMessage

describe('the caller, for the failure limits', () => {
  it('is the connection’s address unless a proxy header is named', () => {
    expect(clientIp(req({ 'x-forwarded-for': '1.2.3.4' }), undefined)).toBe('10.0.0.5')
    expect(clientIp(req({ 'cf-connecting-ip': '203.0.113.9' }), 'CF-Connecting-IP')).toBe('203.0.113.9')
    // Several values: the last, added by the proxy nearest to the hub; never what the caller put first.
    expect(clientIp(req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }), 'x-forwarded-for')).toBe('203.0.113.9')
    expect(clientIp(req({}), 'cf-connecting-ip')).toBe('10.0.0.5')
  })

  it('a caller who sends a new X-Forwarded-For with every guess is still stopped', async () => {
    const create = (key: string, i: number) => fetch(`${base}/api/spaces`, {
      method: 'POST',
      headers: { 'X-Hub-Key': key, 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${i}` },
      body: JSON.stringify({ name: '', memberName: '' }),
    })
    for (let i = 0; i < 12; i++) expect((await create('wrong-key-000000000', i)).status).toBe(404)
    // The right key now gets the same empty 404: the guesser is locked out.
    expect((await create(KEY, 99)).status).toBe(404)
  })
})
