// Admin sign-in for testing.
// IMPORTANT: this login lives in the browser, so it only keeps casual visitors out of the
// admin screens on one device. It is not real security. Before a public launch, admin
// access must move to the server (Supabase accounts with an admin role and row-level
// security), and the default admin/admin password must be gone.

const KEY = 'jai.admin.cred'
const SESSION = 'jai.admin.session'
const DEFAULT_USER = 'admin'
const DEFAULT_PASS = 'admin'

interface Cred { username: string; salt: string; hash: string; mustChange: boolean }

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomSalt(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function load(): Promise<Cred> {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Cred | null
    if (c?.hash) return c
  } catch {
    /* fall through to default */
  }
  const salt = randomSalt()
  return { username: DEFAULT_USER, salt, hash: await sha256(salt + DEFAULT_PASS), mustChange: true }
}

export async function adminLogin(username: string, password: string): Promise<{ ok: boolean; mustChange: boolean }> {
  const c = await load()
  const ok = username.trim().toLowerCase() === c.username.toLowerCase() && (await sha256(c.salt + password)) === c.hash
  if (ok) sessionStorage.setItem(SESSION, c.username)
  return { ok, mustChange: ok && c.mustChange }
}

export function adminSignedIn(): string | null {
  return sessionStorage.getItem(SESSION)
}

export function adminLogout() {
  sessionStorage.removeItem(SESSION)
}

export async function adminMustChange(): Promise<boolean> {
  return (await load()).mustChange
}

export function passwordProblem(username: string, password: string): string | null {
  if (password.length < 10) return 'Use at least 10 characters.'
  if (password.toLowerCase() === 'admin' || password.toLowerCase().includes(username.toLowerCase())) return "Don't use the username in the password."
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) return 'Use letters and at least one number.'
  return null
}

export async function adminChangePassword(username: string, current: string, next: string): Promise<string | null> {
  const c = await load()
  if ((await sha256(c.salt + current)) !== c.hash) return 'The current password is wrong.'
  const problem = passwordProblem(username, next)
  if (problem) return problem
  const salt = randomSalt()
  const cred: Cred = { username: username.trim() || c.username, salt, hash: await sha256(salt + next), mustChange: false }
  localStorage.setItem(KEY, JSON.stringify(cred))
  sessionStorage.setItem(SESSION, cred.username)
  return null
}
