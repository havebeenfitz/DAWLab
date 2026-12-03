import { describe, it, expect, vi } from 'vitest'

const { openExternal } = vi.hoisted(() => ({ openExternal: vi.fn(async (_url: string) => {}) }))
vi.mock('electron', () => ({ shell: { openExternal } }))

import { isWebLink, openWebLink } from '../web-link'

describe('links handed to macOS', () => {
  it('opens web pages and mail only', async () => {
    expect(isWebLink('https://github.com/havebeenfitz/DAWLab/releases')).toBe(true)
    expect(isWebLink('mailto:someone@example.com')).toBe(true)
    for (const bad of ['file:///etc/passwd', 'smb://host/share', 'http://example.com', 'javascript:alert(1)', 'x-apple.systempreferences:', '', 'not a url', 42, null]) {
      expect(isWebLink(bad), String(bad)).toBe(false)
    }
    expect(await openWebLink('file:///Applications/Calculator.app')).toBe(false)
    expect(openExternal).not.toHaveBeenCalled()
    expect(await openWebLink('https://example.com')).toBe(true)
    expect(openExternal).toHaveBeenCalledWith('https://example.com')
  })
})
