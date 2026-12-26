'use client';

/**
 * Tela "Permitir acesso": o Supabase manda para cá quando um conector pede
 * para entrar na sua conta (ver docs/conector-claude.md).
 */
import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import AuthPage from '@/components/Auth/AuthPage';
import { supabase } from '@/lib/supabase';
import styles from './consent.module.css';

interface Request {
  id: string;
  clientName: string;
  redirectHost: string;
  email: string;
}

const EXPECTED_HOST = 'claude.ai';

export default function ConsentPage() {
  const { user, loading } = useAuth();
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    const id = new URLSearchParams(window.location.search).get('authorization_id');
    if (!id) {
      setError('Este endereço só funciona quando aberto pelo pedido de conexão. Comece pelo Claude.');
      return;
    }
    let cancelled = false;
    supabase.auth.oauth.getAuthorizationDetails(id).then(({ data, error }) => {
      if (cancelled) return;
      if (error || !data) {
        setError('Este pedido de conexão expirou ou não é válido. Volte ao Claude e conecte de novo.');
        return;
      }
      // Já autorizado antes: o Supabase devolve direto o endereço de volta.
      if ('redirect_url' in data) {
        window.location.assign(data.redirect_url);
        return;
      }
      setRequest({
        id: data.authorization_id,
        clientName: data.client.name,
        redirectHost: new URL(data.redirect_uri).host,
        email: data.user.email,
      });
    });
    return () => { cancelled = true; };
  }, [userId]);

  const decide = async (allow: boolean) => {
    if (!request) return;
    setBusy(true);
    // As duas chamadas redirecionam de volta para quem pediu.
    const { error } = allow
      ? await supabase.auth.oauth.approveAuthorization(request.id)
      : await supabase.auth.oauth.denyAuthorization(request.id);
    if (error) {
      setError('Não consegui concluir. Volte ao Claude e conecte de novo.');
      setBusy(false);
    }
  };

  if (!loading && !user) return <AuthPage initialMode="login" />;

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        {error ? (
          <p className={styles.error}>{error}</p>
        ) : !request ? (
          <p className={styles.muted}>Carregando…</p>
        ) : (
          <>
            <h1 className={styles.title}>Conectar {request.clientName} ao InvestMap?</h1>
            <p className={styles.muted}>Conta: {request.email}</p>
            <ul className={styles.list}>
              <li>Ver os lançamentos, as contas a pagar e a carteira</li>
              <li>Lançar despesas, receitas, compras e vendas</li>
              <li>Marcar contas como pagas e corrigir lançamentos</li>
              <li>Apagar o que estiver errado, quando você confirmar</li>
            </ul>
            <p className={styles.muted}>O acesso volta para {request.redirectHost}.</p>
            {request.redirectHost !== EXPECTED_HOST && (
              <p className={styles.error}>
                Este pedido não vem do Claude. Se você não sabe de onde ele veio, negue.
              </p>
            )}
            <div className={styles.actions}>
              <button className="btn btn-ghost" disabled={busy} onClick={() => decide(false)}>Negar</button>
              <button className="btn btn-primary" disabled={busy} onClick={() => decide(true)}>Permitir</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
