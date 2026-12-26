// For the page. It never holds a sign-in: the browser sends the cookie by itself, with every request to this site.
// Use PocketBase's SDK as usual, with nothing in its authStore.
const REMEMBERED = 'session:who'; // who was last signed in here (no secret), so that the app can start offline

const remember = (account) => {
  try { if (account) localStorage.setItem(REMEMBERED, JSON.stringify(account)); else localStorage.removeItem(REMEMBERED); } catch { /* only for offline */ }
};
const remembered = () => { try { return JSON.parse(localStorage.getItem(REMEMBERED)); } catch { return null; } };

/**
 * Who is signed in: { id, email, name, role, demo, label, offline }, or null if nobody is.
 * When the server can't be reached: whoever was last signed in here, with `offline: true`. With nobody to remember, it throws.
 */
export async function who() {
  let res = null;
  try { res = await fetch('/auth/me', { cache: 'no-store', headers: { Accept: 'application/json' } }); } catch { /* offline */ }
  if (res?.status === 401) { remember(null); return null; }
  const account = res?.ok ? await res.json().catch(() => null) : null;
  if (account?.id) { remember(account); return { ...account, offline: false }; }
  const last = remembered();
  if (!last) throw new Error('The server can’t be reached.');
  return { ...last, offline: true };
}

/** Go to the sign-in page, and come back to this one afterwards. */
export function goToSignIn(next = location.pathname + location.search + location.hash) {
  location.assign(`/auth/sign-in?next=${encodeURIComponent(next)}`);
}

/** Sign out here and show the sign-in page. It throws if the server can't be reached: only the server can end it. */
export async function signOut() {
  const res = await fetch('/auth/sign-out', { method: 'POST' });
  if (!res.ok) throw new Error('Signing out didn’t work.');
  remember(null);
  location.assign('/auth/sign-in');
}
