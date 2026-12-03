import { shell } from 'electron'

/** Links the app may hand to macOS to open: web pages and mail, never files, shares or other apps' schemes. */
export function isWebLink(url: unknown): url is string {
  if (typeof url !== 'string') return false
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'mailto:'
  } catch {
    return false
  }
}

/** Opens a web link in the browser; anything else is refused. Returns whether it was opened. */
export async function openWebLink(url: unknown): Promise<boolean> {
  if (!isWebLink(url)) {
    console.warn('[web-link] Refused to open a link that is not https or mailto')
    return false
  }
  await shell.openExternal(url)
  return true
}
