# Conector do InvestMap para o Claude

Permite lançar e consultar as finanças pela conversa. É um servidor MCP dentro do próprio app, em `/api/mcp`, protegido pelo login do InvestMap (servidor OAuth do Supabase). Ele usa o token de quem entrou, então o RLS vale como na tela; não usa a service role.

## O que ele faz

| Ferramenta | O que faz |
|---|---|
| `contas_a_pagar` | contas vencidas e a vencer (pelo dia de vencimento) |
| `listar_lancamentos` | lançamentos de um mês |
| `listar_categorias` | categorias existentes |
| `lancar_despesa` | despesa extra, recorrente ou item do cartão |
| `lancar_receita` | receita |
| `marcar_como_pago` | conta recorrente ou extra em aberto vira Pago |

Não apaga lançamentos, não cria mês nem categoria e não altera mês fechado.

## Ligar (uma vez, depois de publicar)

No Supabase, projeto do InvestMap:

1. **Authentication > URL Configuration**: confira se o Site URL é o endereço de produção do app.
2. **Authentication > OAuth Server**: ative e use `/oauth/consent` como *Authorization Path*. Deixe o registro dinâmico de clientes **desligado**.
3. **Authentication > OAuth Apps > Add client**: nome `Claude`, cliente **público**, redirect URI `https://claude.ai/api/mcp/auth_callback`. Copie o Client ID.

No Claude (Configurações > Conectores > Adicionar conector personalizado):

4. URL: `https://investmap-beta.vercel.app/api/mcp`
5. Login OAuth com **seu próprio cliente**: cole o Client ID e deixe o segredo em branco.
6. Entre com o login do InvestMap e clique em **Permitir**.

## Limites

- O token que o Claude guarda é o do seu login: as ferramentas acima são o que o conector oferece, mas a permissão no banco é a da sua conta (só os seus dados).
- Para desligar: remova o conector no Claude e revogue ou apague o cliente no Supabase.
- Os lançamentos aparecem no app ao recarregar a página.
