const APP_ORIGIN = 'https://assistentevirtualmaia-bit.github.io';
const APP_PATH = '/fast-maia/';
const SESSION_MS = 10 * 60 * 1000;
const TICKET_PATTERN = /^[A-Za-z0-9_-]{32}$/;

function corsHeaders(origin) {
  if (origin !== APP_ORIGIN) return null;
  return {
    'Access-Control-Allow-Origin': APP_ORIGIN,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }
  });
}

function ticketFromProtocols(header) {
  return (header || '').split(',').map(part => part.trim()).find(part => part.startsWith('ticket.'))?.slice(7) || '';
}

function roleFromProtocols(header) {
  return (header || '').split(',').map(part => part.trim()).find(part => part.startsWith('role.'))?.slice(5) || '';
}

function newTicket() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  bytes.forEach(byte => binary += String.fromCharCode(byte));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function roomId(ticket) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ticket));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';

    if (url.pathname === '/api/session' && request.method === 'OPTIONS') {
      const headers = corsHeaders(origin);
      return headers ? new Response(null, { status: 204, headers }) : new Response('Forbidden', { status: 403 });
    }

    if (url.pathname === '/api/session' && request.method === 'POST') {
      const headers = corsHeaders(origin);
      if (!headers) return json({ error: 'origin_not_allowed' }, 403);
      const ticket = newTicket();
      const expiresAt = Date.now() + SESSION_MS;
      const id = env.PAIR_ROOMS.idFromName(await roomId(ticket));
      const room = env.PAIR_ROOMS.get(id);
      const created = await room.fetch('https://pair.internal/_create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresAt })
      });
      if (!created.ok) return json({ error: 'session_create_failed' }, 503, headers);
      return json({ ticket, expiresAt }, 201, headers);
    }

    if (url.pathname === '/api/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      if (origin !== APP_ORIGIN) return new Response('Forbidden', { status: 403 });
      const protocolHeader = request.headers.get('Sec-WebSocket-Protocol') || '';
      const ticket = ticketFromProtocols(protocolHeader);
      const role = roleFromProtocols(protocolHeader);
      if (!TICKET_PATTERN.test(ticket) || !['desktop', 'phone'].includes(role)) return new Response('Invalid pairing', { status: 401 });
      const id = env.PAIR_ROOMS.idFromName(await roomId(ticket));
      return env.PAIR_ROOMS.get(id).fetch(request);
    }

    if (request.method === 'GET' && url.pathname.startsWith('/p/')) {
      const ticket = url.pathname.slice(3);
      if (!TICKET_PATTERN.test(ticket)) return new Response('Código de pareamento inválido.', { status: 404 });
      const target = new URL(APP_PATH, APP_ORIGIN);
      target.searchParams.set('modo', 'leitor');
      target.searchParams.set('t', ticket);
      target.searchParams.set('e', url.origin);
      return Response.redirect(target.toString(), 302);
    }

    return new Response('FAST MAIA remote reader relay', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
};

export class PairRoom {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/_create' && request.method === 'POST') {
      const existing = await this.ctx.storage.get('expiresAt');
      if (existing && existing > Date.now()) return new Response('Already created', { status: 409 });
      const { expiresAt } = await request.json();
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + SESSION_MS + 5000) return new Response('Invalid expiry', { status: 400 });
      await this.ctx.storage.put('expiresAt', expiresAt);
      await this.ctx.storage.setAlarm(expiresAt);
      return new Response('Created', { status: 201 });
    }

    const expiry = await this.ctx.storage.get('expiresAt');
    if (!expiry || expiry <= Date.now()) return new Response('Session expired', { status: 410 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected WebSocket', { status: 426 });

    const protocolHeader = request.headers.get('Sec-WebSocket-Protocol') || '';
    const role = roleFromProtocols(protocolHeader);
    if (!['desktop', 'phone'].includes(role)) return new Response('Invalid role', { status: 401 });

    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() || {};
      if (attachment.role === role) socket.close(4001, 'Replaced by a new connection');
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.serializeAttachment({ role, windowStart: Date.now(), messages: 0 });
    this.ctx.acceptWebSocket(server, [role]);
    server.send(JSON.stringify({ type: 'connected', role }));
    for (const socket of this.ctx.getWebSockets()) {
      const peer = socket.deserializeAttachment()?.role;
      if (peer && peer !== role) socket.send(JSON.stringify({ type: 'connected', role }));
    }
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'fastmaia.v1' } });
  }

  webSocketMessage(socket, raw) {
    const attachment = socket.deserializeAttachment() || {};
    const now = Date.now();
    if (now - attachment.windowStart > 5000) { attachment.windowStart = now; attachment.messages = 0; }
    attachment.messages = (attachment.messages || 0) + 1;
    if (attachment.messages > 10) { socket.close(4008, 'Rate limit'); return; }
    socket.serializeAttachment(attachment);

    let message;
    try { message = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); }
    catch { return; }

    if (attachment.role === 'phone' && message.type === 'scan') {
      const code = typeof message.code === 'string' ? message.code.trim() : '';
      if (!code || code.length > 80 || /[\r\n\u0000-\u001f]/.test(code)) return;
      this.sendToRole('desktop', { type: 'scan', code });
      return;
    }

    if (attachment.role === 'desktop' && message.type === 'ack') {
      const code = typeof message.code === 'string' ? message.code.slice(0, 80) : '';
      this.sendToRole('phone', { type: 'ack', code, found: message.found === true });
    }
  }

  sendToRole(role, payload) {
    const serialized = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.deserializeAttachment()?.role === role) {
        try { socket.send(serialized); } catch { socket.close(1011, 'Relay error'); }
      }
    }
  }

  webSocketClose(socket) { try { socket.close(); } catch {} }
  webSocketError(socket) { try { socket.close(1011, 'Socket error'); } catch {} }

  async alarm() {
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(JSON.stringify({ type: 'expired' })); socket.close(4000, 'Session expired'); } catch {}
    }
    await this.ctx.storage.deleteAll();
  }
}
