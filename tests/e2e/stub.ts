// A stand-in for PocketBase with spellfall_saves and the cookie sign-in, for when the real one isn't at hand. It keeps
// to what the page can notice: the addresses, the status codes and the collection's owner-only rules.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Accounts } from './site';

interface Row {
  id: string;
  user: string;
  slot: number;
  [field: string]: unknown;
}

export async function stub(password: string): Promise<Accounts> {
  const people = new Map<string, { id: string; email: string; name: string }>();
  const signIns = new Map<string, string>();
  const records: Row[] = [];
  const newId = () => randomUUID().replaceAll('-', '').slice(0, 15);
  const cookie = (value: string, age: number) => ({
    'set-cookie': `games_session=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax`,
  });
  const server = createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const part of req) body += String(part);
      const url = new URL(req.url!, 'http://x');
      const send = (status: number, json: unknown, headers = {}) =>
        void res
          .writeHead(status, { 'content-type': 'application/json', ...headers })
          .end(JSON.stringify(json));
      const token = /games_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
      // An Authorization header wins over the cookie, as with the real one.
      const me = req.headers.authorization ? undefined : people.get(signIns.get(token) ?? '');

      if (url.pathname === '/auth/me')
        return me ? send(200, { ...me, role: 'member', demo: false, label: '' }) : send(401, {});
      if (url.pathname === '/auth/sign-in' && req.method === 'GET') {
        const next = encodeURI(url.searchParams.get('next') ?? '/');
        return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<form method="post">
          <input type="hidden" name="next" value="${next}"><label>Email <input name="email"></label>
          <label>Password <input name="password" type="password"></label><button>Sign in</button></form>`);
      }
      if (url.pathname === '/auth/sign-in') {
        const form = new URLSearchParams(body);
        const email = form.get('email')!;
        if (!people.has(email) || form.get('password') !== password) return send(401, {});
        const fresh = newId();
        signIns.set(fresh, email);
        return send(303, {}, { location: form.get('next'), ...cookie(fresh, 7776000) });
      }
      // Clears the cookie in this browser only, as the real one does.
      if (url.pathname === '/auth/sign-out') return send(200, {}, cookie('', 0));

      const match = /^\/api\/collections\/spellfall_saves\/records(?:\/(\w+))?$/.exec(url.pathname);
      if (!match) return send(404, {});
      if (!me) return send(401, {});
      const mine = records.filter((r) => r.user === me.id);
      if (req.method === 'GET') {
        const wanted = /^user\s*=\s*["'](\w+)["']$/.exec(url.searchParams.get('filter') ?? '')?.[1];
        const items = mine.filter((r) => !wanted || r.user === wanted);
        return send(200, { page: 1, perPage: 1000, totalItems: items.length, totalPages: 1, items });
      }
      const json = JSON.parse(body) as Omit<Row, 'id'>;
      if (req.method === 'POST') {
        if (json.user !== me.id || mine.some((r) => r.slot === json.slot)) return send(400, {});
        records.push({ ...json, id: newId() } as Row);
        return send(200, records.at(-1));
      }
      const record = mine.find((r) => r.id === match[1]);
      if (!record || (json.user ?? me.id) !== me.id) return send(404, {});
      return send(200, Object.assign(record, json));
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    add: async (email) => void people.set(email, { id: newId(), email, name: '' }),
    endSignIns(email) {
      for (const [token, who] of signIns) if (who === email) signIns.delete(token);
    },
    async close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
