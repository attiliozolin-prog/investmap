/**
 * Conector do InvestMap para o Claude (servidor MCP).
 * Só responde a quem apresenta um login válido do próprio InvestMap.
 */
import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/rateLimit';
import { bearerToken, challenge, publicOrigin } from '@/lib/mcp/http';
import { handleMessage, type RpcResponse } from '@/lib/mcp/protocol';
import { supabaseRepo } from '@/lib/mcp/supabaseRepo';

export const dynamic = 'force-dynamic';
// Um extrato grande grava linha por linha.
export const maxDuration = 60;

const MAX_BATCH = 10;

function unauthorized(req: Request, invalidToken: boolean) {
  return NextResponse.json(
    { error: 'unauthorized' },
    { status: 401, headers: { 'WWW-Authenticate': challenge(publicOrigin(req.headers), invalidToken) } },
  );
}

export async function POST(req: Request) {
  const token = bearerToken(req.headers);
  if (!token) return unauthorized(req, false);

  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    },
  );
  const { data: { user }, error } = await db.auth.getUser(token);
  if (!user) {
    // Supabase fora do ar não é token inválido: o Claude não deve pedir login de novo.
    if (error && (!error.status || error.status >= 500)) {
      return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503 });
    }
    return unauthorized(req, true);
  }

  if (!checkRateLimit(`mcp:${user.id}`, 120, 60_000).allowed) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { status: 400 },
    );
  }

  const batch = Array.isArray(body) ? body : [body];
  if (batch.length === 0 || batch.length > MAX_BATCH) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      { status: 400 },
    );
  }

  const repo = supabaseRepo(db, user.id);
  const responses: RpcResponse[] = [];
  // Em sequência, para dois lançamentos iguais no mesmo pacote caírem na checagem de duplicado.
  for (const message of batch) {
    const response = await handleMessage(message, repo);
    if (response) responses.push(response);
  }

  if (responses.length === 0) return new NextResponse(null, { status: 202 });
  return NextResponse.json(Array.isArray(body) ? responses : responses[0]);
}

// Sem sessão nem fluxo de eventos: só POST.
export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } });
}
