# Banco de dados (Supabase)

- `migrations/`: o histórico de migrações exatamente como está registrado no projeto Supabase (mesmos números e nomes). Toda mudança nova no banco entra aqui como um arquivo novo `AAAAMMDDHHMMSS_nome.sql`, aplicado no projeto e só depois publicado no app.
- `schema.sql`: fotografia do esquema completo de hoje. Inclui o que foi criado antes do histórico começar (carteira, assinaturas). Não é para rodar em produção; serve de referência e para montar um banco de teste do zero.

Os scripts antigos em `scripts/*.sql` ficam como registro do que foi rodado à mão no SQL Editor.
