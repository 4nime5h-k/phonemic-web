const TTL_SECONDS = 86400; // 24h persistent pairing window

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json'
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders(env)
  });
}

function validCode(code) {
  return typeof code === 'string' && /^\d{6}$/.test(code);
}

async function readRoom(env, code) {
  const raw = await env.USEPHONE_CODES.get(`room:${code}`);
  return raw ? JSON.parse(raw) : null;
}

async function writeRoom(env, code, room) {
  await env.USEPHONE_CODES.put(`room:${code}`, JSON.stringify(room), {
    expirationTtl: TTL_SECONDS
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // POST /pair -> register or refresh a 6-digit code
      if (path === '/pair' && request.method === 'POST') {
        const body = await request.json();
        const code = String(body.code || '');
        if (!validCode(code)) return json({ error: 'Invalid 6-digit code' }, 400, env);

        const room = {
          code,
          updatedAt: Date.now(),
          offer: null,
          answer: null,
          iceReceiver: [],
          iceSender: []
        };
        await writeRoom(env, code, room);
        return json({ ok: true, code }, 200, env);
      }

      // DELETE /pair?code=XXXXXX -> explicit disconnect / clear
      if (path === '/pair' && request.method === 'DELETE') {
        const code = url.searchParams.get('code') || '';
        if (validCode(code)) {
          await env.USEPHONE_CODES.delete(`room:${code}`);
        }
        return json({ ok: true }, 200, env);
      }

      // POST /offer -> Sender posts SDP offer (resets previous answer/ICE for clean reconnect)
      if (path === '/offer' && request.method === 'POST') {
        const body = await request.json();
        const code = String(body.code || '');
        if (!validCode(code) || !body.sdp) return json({ error: 'Missing code or sdp' }, 400, env);

        const room = await readRoom(env, code);
        if (!room) return json({ error: 'Code not found' }, 404, env);

        room.offer = body.sdp;
        room.answer = null;
        room.iceReceiver = [];
        room.iceSender = [];
        room.updatedAt = Date.now();
        await writeRoom(env, code, room);
        return json({ ok: true }, 200, env);
      }

      // GET /offer?code=XXXXXX
      if (path === '/offer' && request.method === 'GET') {
        const code = url.searchParams.get('code') || '';
        if (!validCode(code)) return json({ error: 'Invalid code' }, 400, env);

        const room = await readRoom(env, code);
        if (!room) return json({ error: 'Code not found' }, 404, env);
        return json({ offer: room.offer, ice: room.iceSender }, 200, env);
      }

      // POST /answer -> Receiver posts SDP answer
      if (path === '/answer' && request.method === 'POST') {
        const body = await request.json();
        const code = String(body.code || '');
        if (!validCode(code) || !body.sdp) return json({ error: 'Missing code or sdp' }, 400, env);

        const room = await readRoom(env, code);
        if (!room) return json({ error: 'Code not found' }, 404, env);

        room.answer = body.sdp;
        room.updatedAt = Date.now();
        await writeRoom(env, code, room);
        return json({ ok: true }, 200, env);
      }

      // GET /answer?code=XXXXXX
      if (path === '/answer' && request.method === 'GET') {
        const code = url.searchParams.get('code') || '';
        if (!validCode(code)) return json({ error: 'Invalid code' }, 400, env);

        const room = await readRoom(env, code);
        if (!room) return json({ error: 'Code not found' }, 404, env);
        return json({ answer: room.answer, ice: room.iceReceiver }, 200, env);
      }

      // POST /ice -> append ICE candidate for receiver or sender
      if (path === '/ice' && request.method === 'POST') {
        const body = await request.json();
        const code = String(body.code || '');
        const role = body.role;
        if (!validCode(code) || !body.candidate || (role !== 'receiver' && role !== 'sender')) {
          return json({ error: 'Invalid ICE payload' }, 400, env);
        }

        const room = await readRoom(env, code);
        if (!room) return json({ error: 'Code not found' }, 404, env);

        if (role === 'receiver') {
          room.iceReceiver.push(body.candidate);
        } else {
          room.iceSender.push(body.candidate);
        }
        room.updatedAt = Date.now();
        await writeRoom(env, code, room);
        return json({ ok: true }, 200, env);
      }

      // GET /ice?code=XXXXXX&role=receiver|sender -> get peer's ICE candidates
      if (path === '/ice' && request.method === 'GET') {
        const code = url.searchParams.get('code') || '';
        const role = url.searchParams.get('role');
        if (!validCode(code) || (role !== 'receiver' && role !== 'sender')) {
          return json({ error: 'Invalid query' }, 400, env);
        }

        const room = await readRoom(env, code);
        if (!room) return json({ error: 'Code not found' }, 404, env);

        const ice = role === 'receiver' ? room.iceSender : room.iceReceiver;
        return json({ ice }, 200, env);
      }

      return json({ error: 'Not found' }, 404, env);
    } catch (err) {
      return json({ error: 'Server error' }, 500, env);
    }
  }
};
