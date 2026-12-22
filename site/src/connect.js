import { initializeApp, getApps } from 'firebase/app'
import { getDatabase, connectDatabaseEmulator } from 'firebase/database'

// `window.ROOMLEAF` comes from config.js, the one file to edit when deploying.
export function connect({ mockUserToken } = {}) {
  const { firebase, emulator } = window.ROOMLEAF
  if (getApps().length) return { app: getApps()[0], db: getDatabase(getApps()[0]) }
  const app = initializeApp(firebase)
  const db = getDatabase(app)
  if (emulator) connectDatabaseEmulator(db, emulator.host, emulator.port, mockUserToken ? { mockUserToken } : {})
  return { app, db }
}

export function normaliseCode(input) {
  return input.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function prettyCode(code) {
  return code.match(/.{1,4}/g).join('-')
}

export function newCode() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789' // no look-alike characters
  let out = ''
  while (out.length < 16) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 248 && out.length < 16) out += alphabet[b % 31]
    }
  }
  return out
}

export function whoAmI() {
  let id = localStorage.getItem('roomleaf:id')
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('')
    localStorage.setItem('roomleaf:id', id)
  }
  return { id, name: localStorage.getItem('roomleaf:name') || '' }
}
