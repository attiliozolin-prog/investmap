/** Endereços do conector e o documento de descoberta do OAuth (RFC 9728). */

export const MCP_PATH = '/api/mcp';
export const METADATA_PATH = '/.well-known/oauth-protected-resource';

/** Endereço público pelo qual o pedido chegou (na Vercel, o do domínio usado). */
export function publicOrigin(headers: Headers): string {
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? 'localhost';
  const proto = headers.get('x-forwarded-proto') ?? 'https';
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

export function resourceMetadata(origin: string, supabaseUrl: string) {
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [`${supabaseUrl.replace(/\/$/, '')}/auth/v1`],
    bearer_methods_supported: ['header'],
    // Sem "openid": o token de identidade exigiria trocar a chave de assinatura do projeto.
    scopes_supported: ['email'],
    resource_name: 'InvestMap',
  };
}

export function bearerToken(headers: Headers): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '');
  return match ? match[1] : null;
}

/** Cabeçalho do 401: é por ele que o Claude descobre onde pedir o login. */
export function challenge(origin: string, invalidToken: boolean): string {
  const base = `Bearer resource_metadata="${origin}${METADATA_PATH}"`;
  return invalidToken ? `${base}, error="invalid_token"` : base;
}
