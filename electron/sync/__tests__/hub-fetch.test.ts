// @vitest-environment node
import { describe, it, expect } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { HubClient } from '../hub-client'
import { hubFetch, stallWatchdog } from '../hub-fetch'
import { outsideSync, runCancellable } from '../cancel'

/** A server that answers headers and then never sends the rest. */
async function stuckServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' })
    res.write('{"log":')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

describe('hub requests never hang', () => {
  it('a request whose answer stalls fails after its deadline', async () => {
    const { server, base } = await stuckServer()
    try {
      const res = await hubFetch(`${base}/api/space`, {}, 300)
      await expect(res.text()).rejects.toThrow()
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('HubClient JSON calls go through the deadline', async () => {
    const { server, base } = await stuckServer()
    try {
      const client = new HubClient(base, 't'.repeat(32), '/space/projects/p')
      const started = Date.now()
      await expect(Promise.race([
        client.getProject(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('no deadline')), 65_000)),
      ])).rejects.not.toThrow('no deadline')
      expect(Date.now() - started).toBeLessThan(65_000)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }, 70_000)
})

describe('Cancel stops a sync', () => {
  it('a request inside a cancelled sync stops at once, and later ones fail without going out', async () => {
    const { server, base } = await stuckServer()
    let requests = 0
    server.on('request', () => { requests++ })
    try {
      const ctrl = new AbortController()
      await runCancellable(ctrl.signal, async () => {
        const res = await hubFetch(`${base}/api/space`, {}, 60_000)
        const body = res.text()
        ctrl.abort(new Error('Sync cancelled.'))
        await expect(body).rejects.toThrow()
        await expect(hubFetch(`${base}/api/space`)).rejects.toThrow('Sync cancelled.')
        expect(stallWatchdog().signal.aborted).toBe(true)
      })
      expect(requests).toBe(1)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('requests outside a sync are not touched by a cancel', async () => {
    const ctrl = new AbortController()
    ctrl.abort(new Error('Sync cancelled.'))
    await runCancellable(ctrl.signal, async () => {})
    expect(stallWatchdog().signal.aborted).toBe(false)
  })

  it('what a sync sets off to outlive it (the live events stream) is not stopped by its Cancel', async () => {
    const ctrl = new AbortController()
    ctrl.abort(new Error('Sync cancelled.'))
    await runCancellable(ctrl.signal, async () => {
      expect(stallWatchdog().signal.aborted).toBe(true)
      expect(outsideSync(() => stallWatchdog().signal.aborted)).toBe(false)
    })
  })
})
