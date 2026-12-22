// The one account that sees every room. The database rules decide what it may
// do; the marker below only saves a detour over the login page.
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import { ref, get } from 'firebase/database'
import { connect } from './connect.js'

const MARK = 'roomleaf:admin'
export const looksLikeAdmin = () => localStorage.getItem(MARK) !== null
export const forgetAdmin = () => localStorage.removeItem(MARK)

const emulated = password => connect({ mockUserToken: {
  sub: 'admin', email: password === window.ROOMLEAF.emulator.adminCode ? window.ROOMLEAF.adminEmail : 'nobody@example.com',
} }).db

export async function logIn(email, password) {
  let db
  if (window.ROOMLEAF.emulator) db = emulated(password)
  else {
    db = connect().db
    await signInWithEmailAndPassword(getAuth(), email, password)
  }
  await get(ref(db, 'index')) // refuses anyone who is not the admin
  localStorage.setItem(MARK, window.ROOMLEAF.emulator ? password : '1')
}

// The database as seen by the admin, or null when nobody is logged in here.
export async function adminSession() {
  if (!looksLikeAdmin()) return null
  if (window.ROOMLEAF.emulator) return emulated(localStorage.getItem(MARK))
  const { db } = connect()
  const user = await new Promise(resolve => { const stop = onAuthStateChanged(getAuth(), u => { stop(); resolve(u) }) })
  return user ? db : null
}

export async function logOut() {
  forgetAdmin()
  if (!window.ROOMLEAF.emulator) await signOut(getAuth())
}
