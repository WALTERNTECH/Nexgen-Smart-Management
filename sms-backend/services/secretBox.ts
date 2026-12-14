import crypto from 'crypto'

/**
 * Encrypts settings secrets (M-Pesa keys) before they are stored.
 * AES-256-GCM with a key from SETTINGS_KEY, falling back to JWT_SECRET.
 */
function key(): Buffer {
  const material = process.env.SETTINGS_KEY || process.env.JWT_SECRET || 'dev-settings-key'
  return crypto.createHash('sha256').update(`nexgen-settings:${material}`).digest()
}

export function seal(plain: string): string {
  if (!plain) return ''
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `v1.${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${data.toString('base64')}`
}

export function open(sealed: string | undefined | null): string {
  if (!sealed) return ''
  const [v, iv, tag, data] = sealed.split('.')
  if (v !== 'v1' || !iv || !tag || !data) return ''
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'))
    decipher.setAuthTag(Buffer.from(tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}
