import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'
import { getAuth, inMemoryPersistence, setPersistence, signInAnonymously, signInWithCustomToken, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js'
import { getDatabase, ref, onValue, query, orderByChild, equalTo } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js'
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js'

const firebaseConfig = {
  apiKey: 'AIzaSyD5mwAHrvCi7mdA5r0Fp_4n99pNUEJ__hs',
  authDomain: 'bonoid-2c468.firebaseapp.com',
  databaseURL: 'https://bonoid-2c468-default-rtdb.firebaseio.com',
  projectId: 'bonoid-2c468',
  storageBucket: 'bonoid-2c468.firebasestorage.app',
  messagingSenderId: '639486433884',
  appId: '1:639486433884:web:c3d32c0ce129113c29a499',
  measurementId: 'G-TZMFB5N2',
}
const app = initializeApp(firebaseConfig, 'coffeeman-recruitment')
const db = getDatabase(app)
const auth = getAuth(app)
const functions = getFunctions(app, 'us-central1')
const ready = setPersistence(auth, inMemoryPersistence)

export async function call(name, data) {
  if (!navigator.onLine) throw new Error('Нет подключения к интернету. Проверьте сеть и повторите попытку.')
  return (await httpsCallable(functions, name, { timeout: 35_000 })(data)).data
}

export function watch(path, next, failed, published = false) {
  const source = ref(db, `vacancies/${path}`)
  return onValue(published ? query(source, orderByChild('published'), equalTo(true)) : source,
    snapshot => next(snapshot.val()), failed)
}

export function watchConnection(next) {
  return onValue(ref(db, '.info/connected'), snapshot => next(snapshot.val() === true))
}

export async function candidateSession() {
  await ready
  if (!auth.currentUser) await signInAnonymously(auth)
}

export async function hrSignIn(token) {
  await ready
  const { user } = await signInWithCustomToken(auth, token)
  return (await user.getIdTokenResult()).claims.recruitmentRole
}

export async function clearSession() {
  await ready
  await signOut(auth)
}
