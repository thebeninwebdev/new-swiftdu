import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { PortalPurpose } from '@/lib/sammy/portal-linking'

const { CHRISTMAS_STATIC_LOGO, getSwiftDULogo, isChristmasLogoActive } = await import('@/lib/seasonal-logo')

const { checkPortalChallenge, confirmPortalCode, sendPortalCode } =
  await import('@/lib/sammy/portal-linking')

class PortalError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

function isPortalError(error: unknown): error is Error & { status: number; code: string } {
  return error instanceof Error &&
    'status' in error && typeof error.status === 'number' &&
    'code' in error && typeof error.code === 'string' &&
    error.status >= 400 && error.status <= 599
}

const PORTAL_LOGOS = new Map([
  ['/logo.png', 'image/png'],
  ['/logo-christmas.gif', 'image/gif'],
  ['/logo-christmas.png', 'image/png'],
])
const PORTAL_ROUTES = new Set([
  'GET /telegram/connect',
  'POST /telegram/connect/request-code',
  'POST /telegram/connect/confirm',
  'GET /whatsapp/connect',
  'POST /whatsapp/connect/request-code',
  'POST /whatsapp/connect/confirm',
])
const FORM_MAX_BYTES = 8192
const FORM_PROOF_LIFETIME_MS = 20 * 60 * 1000
const DEFAULT_PORTAL_ORIGIN = 'https://swiftdu-orders.onrender.com'

/**
 * Some Telegram in-app webviews omit the Origin header on a normal form POST.
 * Use a short-lived signed form proof in addition to rejecting known cross-site
 * submissions. The proof is tied to the unguessable linking token and channel.
 * There is no cookie or dependency on the public/Vercel website.
 */
function formSigningKey() {
  const key = process.env.SAMMY_LINK_OTP_SECRET?.trim()
  return key && key.length >= 32 ? key : null
}

function formSignature(secret: string, purpose: PortalPurpose, token: string, expiry: string) {
  return createHmac('sha256', secret)
    .update(`sammy-portal-form-v1:${purpose}:${token}:${expiry}`)
    .digest('hex')
}

export function issuePortalFormProof(purpose: PortalPurpose, token: string, now = Date.now()) {
  const secret = formSigningKey()
  if (!secret) return null
  const expiry = (now + FORM_PROOF_LIFETIME_MS).toString(36)
  return `${expiry}.${formSignature(secret, purpose, token, expiry)}`
}

export function assertPortalFormAllowed(
  headers: IncomingMessage['headers'],
  purpose: PortalPurpose,
  token: string,
  proof: string | null,
  now = Date.now()
) {
  const rejected = () => new PortalError(403, 'INVALID_FORM_PROOF', 'The connection form was rejected. Open a fresh link from Sammy.')
  // A real cross-origin browser submission remains forbidden.
  const fetchSite = String(headers['sec-fetch-site'] || '').toLowerCase()
  if (fetchSite === 'cross-site') throw rejected()
  const origin = String(headers.origin || '').trim()
  const publicOrigin = process.env.SAMMY_PORTAL_ORIGIN?.trim() || DEFAULT_PORTAL_ORIGIN
  let canonical: string
  try {
    canonical = new URL(publicOrigin).origin
    if (!canonical.startsWith('https://')) throw new Error('The portal must use HTTPS')
  } catch {
    throw new PortalError(503, 'PORTAL_ORIGIN_INVALID', 'Account verification is temporarily unavailable.')
  }
  // Telegram in-app browsers may omit Origin or send the opaque "null" value.
  // Either is accepted ONLY with a fresh signed proof from our own GET page.
  if (origin && origin !== 'null' && origin !== canonical) throw rejected()

  const secret = formSigningKey()
  const match = typeof proof === 'string' && /^([a-z0-9]{1,16})\.([0-9a-f]{64})$/.exec(proof)
  if (!secret || !match) throw rejected()
  const expiry = Number.parseInt(match[1], 36)
  if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + FORM_PROOF_LIFETIME_MS + 1000) throw rejected()
  const expected = Buffer.from(formSignature(secret, purpose, token, match[1]), 'hex')
  const actual = Buffer.from(match[2], 'hex')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw rejected()
}


export function isSammyPortalRoute(method: string, pathname: string) {
  return PORTAL_ROUTES.has(`${method} ${pathname}`) || (method === 'GET' && PORTAL_LOGOS.has(pathname))
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function html(response: ServerResponse, status: number, content: string) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    'Pragma': 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  })
  response.end(content)
}

type PortalView = 'email' | 'code' | 'success' | 'unavailable'

export function renderSammyPortalPage(purpose: PortalPurpose, token: string, {
  view = 'email', message = '', email = '', resultUrl, now = Date.now(), error = false,
}: {
  view?: PortalView; message?: string; email?: string; resultUrl?: string; now?: number; error?: boolean
} = {}) {
  const channel = purpose === 'telegram' ? 'Telegram' : 'WhatsApp'
  const action = purpose === 'telegram' ? '/telegram/connect' : '/whatsapp/connect'
  const proof = issuePortalFormProof(purpose, token)
  if (!proof && view !== 'success') view = 'unavailable'
  const hidden = `<input type="hidden" name="token" value="${escapeHtml(token)}"><input type="hidden" name="csrf" value="${proof || ''}">`
  const escapedEmail = escapeHtml(email)
  const startUrl = `${action}?token=${encodeURIComponent(token)}`
  const alert = message
    ? `<p role="${error ? 'alert' : 'status'}" class="notice${error ? ' error' : ''}">${escapeHtml(message)}</p>`
    : ''
  const step = view === 'code' ? 2 : view === 'success' ? 3 : 1
  const logo = `<picture>${isChristmasLogoActive(now) ? `<source media="(prefers-reduced-motion: reduce)" srcset="${CHRISTMAS_STATIC_LOGO}">` : ''}<img class="logo" src="${getSwiftDULogo(now)}" alt="SwiftDU" width="${isChristmasLogoActive(now) ? 480 : 512}" height="${isChristmasLogoActive(now) ? 226 : 512}"></picture>`
  const channelIcon = purpose === 'whatsapp'
    ? '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20.5 11.6a8.5 8.5 0 0 1-12.8 7.3L3 20l1.2-4.5a8.5 8.5 0 1 1 16.3-3.9Z"/><path d="M9 8c-.8 0-1.4.7-1.3 1.6.3 2.7 3.4 5.7 6.1 6 .9.1 1.7-.6 1.7-1.4l-2.2-1.2-.9.9c-1.3-.5-2.3-1.5-2.8-2.8l.8-.8L9 8Z"/></svg>'
    : '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m3 10 18-7-4 18-6-6-4 3 1-6 10-7-11 6Z"/></svg>'
  const shield = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 22c5-2 8-5 8-11V5l-8-3-8 3v6c0 6 3 9 8 11Z"/><path d="m9 12 2 2 4-4"/></svg>'
  let content: string
  if (view === 'success') {
    content = `<div class="success-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg></div>
      <h1>You're connected!</h1><p class="intro">Your SwiftDU account is now linked to ${channel}. You can return to your chat and continue with Sammy.</p>
      ${resultUrl ? `<a class="primary" href="${escapeHtml(resultUrl)}">Return to ${channel}</a>` : `<p class="hint">Close this page to return to ${channel}.</p>`}`
  } else if (view === 'unavailable') {
    content = `<h1>Unable to connect</h1>${alert || '<p class="intro">Account verification is temporarily unavailable. Please try again later.</p>'}<p class="hint">Return to Sammy and request a fresh connection link.</p>`
  } else if (view === 'code') {
    content = `<div class="eyebrow">STEP 2 OF 2</div><h1>Check your email</h1>
      <p class="intro">Enter the eight-digit verification code from your SwiftDU email${email ? ` <strong>${escapedEmail}</strong>` : ''}.</p>
      ${alert}
      <form action="${action}/confirm" method="post">
        ${hidden}<input type="hidden" name="email" value="${escapedEmail}">
        <label for="code">Verification code</label>
        <input class="code" id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" maxlength="8" placeholder="00000000" aria-describedby="code-help" required>
        <p class="field-hint" id="code-help">Enter all 8 digits. Your code expires after 10 minutes.</p>
        <button class="primary" type="submit">Verify &amp; connect <span aria-hidden="true">→</span></button>
      </form>
      <div class="help"><strong>Didn't receive your code?</strong><p>Check your spam or junk folder for an email from SwiftDU.</p>
      <div class="actions">${email ? `<form action="${action}/request-code" method="post">${hidden}<input type="hidden" name="email" value="${escapedEmail}"><button type="submit" class="text-button">Resend code</button></form>` : ''}<a href="${escapeHtml(startUrl)}">${email ? 'Change email' : 'Request a code'}</a></div>
      ${email ? '<p class="field-hint">You can request another code after 60 seconds.</p>' : ''}</div>`
  } else {
    content = `<div class="eyebrow">STEP 1 OF 2</div><h1>Connect your account</h1>
      <p class="intro">Link your SwiftDU account to ${channel} so you can ${purpose === 'whatsapp' ? 'place orders, track errands and get updates with Sammy.' : 'access your staff tools with Sammy.'}</p>
      ${alert}
      <form action="${action}/request-code" method="post">
        ${hidden}
        <label for="email">SwiftDU email address</label>
        <input id="email" name="email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="you@example.com" value="${escapedEmail}" aria-describedby="email-help" required>
        <p class="field-hint" id="email-help">Use the email address on your existing SwiftDU account.</p>
        <button class="primary" type="submit">Send verification code <span aria-hidden="true">→</span></button>
      </form>
      <p class="hint"><a href="${escapeHtml(startUrl + '&step=code')}">Already have a code?</a></p>`
  }
  const title = `Connect ${channel} to SwiftDU`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title}</title><style>
  :root{color-scheme:light;--ink:#161127;--muted:#615b70;--purple:#4b2387;--edge:#e6e1ee}
  *{box-sizing:border-box}body{margin:0;color:var(--ink);background:radial-gradient(ellipse at 50% 0,#ece5fc 0,transparent 55%),#f8f7fb;font:16px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px 16px}
  main{width:100%;max-width:440px}.brand{display:flex;align-items:center;justify-content:center;gap:14px;margin:0 0 20px}.logo{display:block;height:48px;width:auto;max-width:150px;object-fit:contain;border-radius:6px}.connection{display:grid;place-items:center;width:28px;height:28px;color:#8d809e;font-size:21px}.channel{display:grid;place-items:center;width:48px;height:48px;border-radius:14px;background:${purpose === 'whatsapp' ? '#e1f6e8;color:#167342' : '#e1f4fa;color:#16789c'}}
  .panel{background:white;border:1px solid var(--edge);border-radius:24px;padding:32px;box-shadow:0 16px 45px #3524500c}.progress{display:flex;gap:6px;margin-bottom:30px}.progress span{height:4px;border-radius:4px;flex:1;background:#eeeaf3}.progress .active{background:var(--purple)}
  .eyebrow{color:var(--purple);font-size:11px;font-weight:750;letter-spacing:.13em;margin-bottom:8px}h1{font-size:clamp(25px,5vw,30px);letter-spacing:-.045em;line-height:1.15;margin:0 0 12px;font-weight:750}.intro{color:var(--muted);margin:0 0 26px;overflow-wrap:anywhere;font-size:15px}.intro strong{color:var(--ink)}
  form{margin:0}label{display:block;font-size:14px;font-weight:650;margin:0 0 8px}input:not([type=hidden]){display:block;background:#fff;border:1px solid #ccc6d7;border-radius:12px;padding:14px;width:100%;min-height:54px;font:inherit;color:var(--ink)}input::placeholder{color:#8b8499}input:focus{outline:3px solid #e5d8ff;outline-offset:1px;border-color:var(--purple)}.code{font-size:22px!important;font-variant-numeric:tabular-nums;letter-spacing:.22em;text-align:center;font-weight:650}.field-hint{font-size:12px;color:var(--muted);margin:8px 0 0}
  .primary{margin-top:22px;width:100%;min-height:52px;display:flex;justify-content:center;align-items:center;gap:10px;padding:13px 16px;color:white;background:var(--purple);text-align:center;border:0;border-radius:12px;font:inherit;font-weight:650;text-decoration:none;cursor:pointer}.primary:hover{background:#3e1c71}.primary:active{transform:translateY(1px)}
  a,.text-button{color:var(--purple);font-weight:650;text-decoration:underline;text-underline-offset:3px}.text-button{border:0;background:none;font:inherit;font-weight:650;padding:0;cursor:pointer}.hint{color:var(--muted);font-size:13px;text-align:center;margin:20px 0 0}.help{margin-top:24px;border-top:1px solid var(--edge);padding-top:20px;font-size:13px;color:var(--muted)}.help strong{color:var(--ink)}.help p{margin:5px 0 0}.actions{display:flex;gap:20px;flex-wrap:wrap;align-items:center;margin-top:12px}.notice{padding:12px 14px;background:#f4edff;border:1px solid #e8dcfb;border-radius:10px;font-size:13px;color:#4c3180;overflow-wrap:anywhere;margin:0 0 18px}.notice.error{background:#fff2f2;border-color:#f5caca;color:#a02230}.security{display:flex;justify-content:center;align-items:center;gap:6px;font-size:12px;color:var(--muted);margin:20px 0 0}.foot{color:var(--muted);font-size:11px;text-align:center;margin:7px 0 0}.success-icon{display:grid;place-items:center;width:64px;height:64px;margin-bottom:22px;background:#e2f8e9;color:#187443;border-radius:50%}button:focus-visible,a:focus-visible{outline:3px solid #a58cdb;outline-offset:4px}
  @media(max-width:420px){body{padding:20px 14px;place-items:start center}main{margin-top:clamp(12px,6vh,52px)}.panel{padding:25px 20px;border-radius:20px}.progress{margin-bottom:23px}.brand{margin-bottom:16px}}
  @media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}}
  </style></head><body><main><div class="brand">${logo}<span class="connection" aria-hidden="true">↔</span><span class="channel" aria-label="${channel}">${channelIcon}</span></div><section class="panel" aria-label="${title}">${view === 'unavailable' ? '' : `<div class="progress" aria-hidden="true"><span class="active"></span><span class="${step >= 2 ? 'active' : ''}"></span></div>`}${content}</section><p class="security">${shield} Secure account verification</p><p class="foot">SwiftDU staff will never ask for your verification code.</p></main></body></html>`
}

async function servePortalLogo(response: ServerResponse, pathname: string) {
  const type = PORTAL_LOGOS.get(pathname)
  if (!type) return
  try {
    // Only fixed, allowlisted public brand assets can reach the filesystem.
    const asset = await readFile(new URL('../../public' + pathname, import.meta.url))
    response.writeHead(200, {
      'Content-Type': type, 'Content-Length': asset.length,
      'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
    })
    response.end(asset)
  } catch {
    response.writeHead(404, { 'Cache-Control': 'no-store' })
    response.end()
  }
}

async function readForm(request: IncomingMessage) {
  const type = String(request.headers['content-type'] || '')
  if (!type.startsWith('application/x-www-form-urlencoded')) {
    throw new PortalError(415, 'UNSUPPORTED_CONTENT_TYPE', 'Please use the provided connection form.')
  }
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > FORM_MAX_BYTES) throw new PortalError(413, 'TOO_LARGE', 'The submitted form is too large.')
    chunks.push(buffer)
  }
  const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
  const token = params.get('token') || ''
  if (token.length > 128) throw new PortalError(400, 'BAD_TOKEN', 'Invalid connection link.')
  return { token, email: params.get('email'), code: params.get('code'), csrf: params.get('csrf') }
}

export async function handleSammyPortal(request: IncomingMessage, response: ServerResponse) {
  const pathname = new URL(request.url || '/', 'http://localhost').pathname
  if (!isSammyPortalRoute(request.method || '', pathname)) return false
  if (request.method === 'GET' && PORTAL_LOGOS.has(pathname)) {
    await servePortalLogo(response, pathname)
    return true
  }
  const purpose: PortalPurpose = pathname.startsWith('/telegram/') ? 'telegram' : 'whatsapp'
  const endpoint = purpose === 'telegram' ? '/telegram/connect' : '/whatsapp/connect'
  let token = ''
  let email = ''
  let view: PortalView = 'email'
  try {
    if (request.method === 'GET') {
      token = new URL(request.url || '/', 'http://localhost').searchParams.get('token') || ''
      await checkPortalChallenge(purpose, token)
      view = new URL(request.url || '/', 'http://localhost').searchParams.get('step') === 'code' ? 'code' : 'email'
      html(response, 200, renderSammyPortalPage(purpose, token, { view }))
      return true
    }

    // Do not depend on webview Origin headers or proxy Host matching.
    // The signed form proof rejects tampering and foreign submissions.
    const form = await readForm(request)
    token = form.token
    email = (form.email || '').trim().slice(0, 254)
    assertPortalFormAllowed(request.headers, purpose, token, form.csrf)
    if (pathname === endpoint + '/request-code') {
      await sendPortalCode(purpose, token, form.email)
      html(response, 200, renderSammyPortalPage(purpose, token, {
        view: 'code', email, message: 'If this is a verified and eligible SwiftDU account, a verification code has been emailed.',
      }))
      return true
    }
    if (pathname === endpoint + '/confirm') {
      view = 'code'
      const completed = await confirmPortalCode(purpose, token, form.code)
      html(response, 200, renderSammyPortalPage(purpose, token, { view: 'success', resultUrl: completed.returnUrl || undefined }))
      return true
    }
    throw new PortalError(404, 'NOT_FOUND', 'Not found.')
  } catch (error) {
    const status = isPortalError(error) ? error.status : 500
    const message = isPortalError(error) ? error.message : 'Verification is unavailable. Please try again later.'
    if (!isPortalError(error)) {
      console.error('[Sammy Portal] unexpected error', { purpose, name: error instanceof Error ? error.name : 'Error' })
    }
    const errorCode = isPortalError(error) ? error.code : ''
    if (errorCode === 'RATE_LIMITED' && pathname === endpoint + '/request-code') view = 'code'
    if (['LINK_EXPIRED', 'LINK_ALREADY_USED', 'INVALID_FORM_PROOF', 'ACCOUNT_NOT_ELIGIBLE', 'STAFF_NOT_ELIGIBLE', 'ACCOUNT_ALREADY_LINKED', 'PORTAL_NOT_CONFIGURED'].includes(errorCode)) view = 'unavailable'
    html(response, status, renderSammyPortalPage(purpose, token, { view, email, message, error: true }))
    return true
  }
}
