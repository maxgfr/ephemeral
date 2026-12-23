// The room's IndexedDB. The old address, maxgfr.github.io, is one origin for
// every project of the account, so storage there is shared with unrelated apps:
// the database carries the app's name (/move.html copies it here under the same
// one), and it holds what does not belong in localStorage.
//
//   keys   the presenter's pqbox signing keys (room/identity.js), as bytes:
//          kept out of localStorage, but readable by any script on the origin
//   rooms  each room's polls and questions (tens of KB at the caps)
const DB_NAME = 'ephemeral'
const STORES = ['keys', 'rooms']

let opening = null

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      for (const name of STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB refused to open'))
  }).catch(err => {
    opening = null
    throw err
  })
  return opening
}

// { get, set, delete, entries } over one store. Every call rejects when IndexedDB is
// missing, blocked or full; callers decide what that means.
export function idbStore(name) {
  const run = async (mode, work) => {
    const used = open()
    const db = await used
    let tx
    try {
      tx = db.transaction(name, mode)
    } catch {
      // The browser may close the connection under a page that stays open. A new
      // one, or nothing would be saved until a reload that loses it.
      if (opening === used) opening = null
      tx = (await open()).transaction(name, mode)
    }
    return new Promise((resolve, reject) => {
      const req = work(tx.objectStore(name))
      if (mode === 'readwrite') tx.commit?.() // now: the page may be about to reload
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB request failed'))
    })
  }
  return {
    get: key => run('readonly', s => s.get(key)),
    entries: () => run('readonly', s => {
      const [keys, values] = [s.getAllKeys(), s.getAll()]
      return { get result() { return keys.result.map((k, i) => [k, values.result[i]]) } }
    }),
    set: async (key, value) => void (await run('readwrite', s => s.put(value, key))),
    delete: async key => void (await run('readwrite', s => s.delete(key))),
  }
}
