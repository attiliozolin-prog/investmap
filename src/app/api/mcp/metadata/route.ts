import { NextResponse } from 'next/server';
import { publicOrigin, resourceMetadata } from '@/lib/mcp/http';

export const dynamic = 'force-dynamic';

/** Servido em /.well-known/oauth-protected-resource (ver next.config.js). */
export function GET(req: Request) {
  return NextResponse.json(
    resourceMetadata(publicOrigin(req.headers), process.env.NEXT_PUBLIC_SUPABASE_URL!),
  );
}
