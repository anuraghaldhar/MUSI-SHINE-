// Firebase Auth (Google) + Firestore sync. Inactive until CONFIG.firebase.apiKey is set in config.js.
// The firebase config is public by design; data is protected by Firestore security rules (users/{uid}).
import { CONFIG } from './config.js?v=20';

const V = '10.14.1';
const B = `https://www.gstatic.com/firebasejs/${V}/`;
let fb = null;
let fsp = null;

export const authReady = () => !!(CONFIG.firebase && CONFIG.firebase.apiKey);

async function load() {
  if (fb) return fb;
  const [app, auth] = await Promise.all([import(B + 'firebase-app.js'), import(B + 'firebase-auth.js')]);
  const a = app.initializeApp(CONFIG.firebase);
  fb = { app: a, auth: auth.getAuth(a), A: auth };
  return fb;
}

async function store() {
  if (!fsp) {
    fsp = import(B + 'firebase-firestore.js').then(async (F) => {
      const f = await load();
      return { db: F.getFirestore(f.app), F };
    });
  }
  return fsp;
}

const mapUser = (u) => u && {
  id: u.uid,
  email: u.email || '',
  name: u.displayName || u.email || 'Listener',
  avatar: u.photoURL || '',
};

export async function getUser() {
  if (!authReady()) return null;
  try {
    const { auth } = await load();
    await Promise.race([auth.authStateReady(), new Promise((r) => setTimeout(r, 8000))]);
    return mapUser(auth.currentUser);
  } catch {
    return null;
  }
}

export async function signInGoogle() {
  const { auth, A } = await load();
  const r = await A.signInWithPopup(auth, new A.GoogleAuthProvider());
  return mapUser(r.user);
}

export async function signOut() {
  const { auth, A } = await load();
  await A.signOut(auth);
}

export async function cloudLoad(uid) {
  const { db, F } = await store();
  const s = await F.getDoc(F.doc(db, 'users', uid));
  return s.exists() ? s.data() : null;
}

export async function cloudSave(uid, patch, profile) {
  const { db, F } = await store();
  await F.setDoc(F.doc(db, 'users', uid), { ...patch, ...(profile || {}), updated: Date.now() }, { merge: true });
}
