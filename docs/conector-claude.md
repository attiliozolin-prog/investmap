# Conector do InvestMap para o Claude

Permite lançar e consultar as finanças pela conversa. É um servidor MCP dentro do próprio app, em `/api/mcp`, protegido pelo login do InvestMap (servidor OAuth do Supabase). Ele usa o token de quem entrou, então o RLS vale como na tela; não usa a service role.

## O que ele faz

| Ferramenta | O que faz |
|---|---|
| `contas_a_pagar`, `listar_lancamentos`, `listar_categorias`, `listar_investimentos` | consultas |
| `importar_extrato` | várias linhas de uma vez: prévia sem gravar, checagem de repetidos e depois gravação |
| `lancar_despesa`, `lancar_receita` | um lançamento |
| `lancar_investimento` | compra ou venda na carteira, com posição e imposto como no app |
| `marcar_como_pago`, `editar_lancamento` | pagamento e correção |
| `apagar_lancamento`, `apagar_investimento` | apaga com confirmação, guardando cópia |
| `listar_apagados`, `restaurar_apagado` | lixeira dos lançamentos |

Não cria mês nem categoria, não altera mês fechado, não move dinheiro. A leitura do arquivo do extrato é feita pelo Claude na conversa; o conector recebe as linhas já separadas.

Operação de investimento só é desfeita se foi lançada pelo conector e não houver outra depois que mude o custo. Operação apagada não volta pela lixeira: lança-se de novo.

## Ligar (uma vez, depois de publicar)

No Supabase, projeto do InvestMap:

0. **SQL Editor**: rode `supabase/migrations/20261226010000_create_connector_trash.sql` (a lixeira). Sem ela, o conector não apaga nada.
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
