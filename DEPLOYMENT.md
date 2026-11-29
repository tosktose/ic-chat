# Publicação do IC Chat

Este guia descreve a publicação web do IC Chat usando Supabase, GitHub e Cloudflare Pages.

## Estado deste projeto

- Repositório: `tosktose/ic-chat`
- Branch de produção: `codex/supabase-vercel-setup`
- Projeto Cloudflare Pages: `ic-chat` (`tosktose/ic-chat`)
- URL pretendida da aplicação: `https://www.icchat.com.br`
- Schema próprio no Supabase: `ic_chat`

### Situação observada em 28/11/2026 (horário de São Paulo)

- O painel confirma que `ic-chat` publica automaticamente a branch `codex/supabase-vercel-setup`, com `npm run build:web` e saída `apps/desktop/out/web`.
- O deployment de produção atual é o commit `ccc629b` (`fix(web): remove unsupported apex redirect rule`), publicado com sucesso.
- `https://www.icchat.com.br` abre a landing page publicada e responde pelo Cloudflare Pages (`ic-chat.pages.dev`).
- O log do deploy confirma 28 regras de redirecionamento e 4 regras de cabeçalho válidas, sem a regra absoluta inválida para o domínio raiz.
- `https://icchat.com.br` responde `402 DEPLOYMENT_DISABLED` pela Vercel. O domínio raiz precisa voltar a redirecionar para `www` ou ser direcionado ao Pages.
- Os nameservers atuais são `dns1.kinghost.com.br` e `dns2.kinghost.com.br`; o assistente do Cloudflare exige transferir o DNS para a Cloudflare antes de anexar o domínio raiz ao Pages. Preserve/recrie os registros existentes (especialmente e-mail) antes de qualquer troca de nameservers.

## Supabase

1. Confirme que a migration `supabase/migrations/20261028_000001_create_ic_chat_schema.sql` foi aplicada no projeto correto.
2. Depois das migrations `20261029_000002` a `20261029_000005`, aplique `supabase/migrations/20261029_000006_affiliates.sql` para ativar atribuição de indicações, painel, segurança e comissões.
3. Confirme que o schema `ic_chat` está habilitado na Data API. Mantenha os demais schemas do projeto como estavam.
4. Em Authentication, habilite os provedores de login necessários. O cadastro por e-mail e o login Google usam a origem atual da aplicação como destino.
5. Preserve o Site URL global existente, pois este projeto Supabase atende outros aplicativos.
6. Mantenha o Site URL global atual, pois esse projeto Supabase atende outros aplicativos. Em Redirect URLs, inclua `https://www.icchat.com.br/**` e `https://icchat.com.br/**`, além do domínio legado da Vercel enquanto ele continuar sendo usado.
7. O callback OAuth do Google é o callback do Supabase: `https://umnoiivuntnvsxkysvrr.supabase.co/auth/v1/callback`. Esse endereço precisa estar autorizado no cliente OAuth do Google.

### WhatsApp pela Evolution API na web

Em produção, as migrations de WhatsApp, sincronização, IA, equipe e planos estão aplicadas. As funções `whatsapp-evolution` (v4), `whatsapp-evolution-hook` (v7), `team-invite` (v3) e `ai-chat` (v6) estão ativas. A função de webhook não usa JWT do usuário porque é chamada pela Evolution; ela autentica cada evento com um token aleatório exclusivo por empresa. A conexão por QR está disponível no navegador e no Windows. O site lê `evolution_url` e `evolution_api_key` do painel do Super Admin; uma instância é criada por empresa e o fluxo web aceita um número por empresa. A função de conexão exige uma assinatura ativa ou teste válido e restringe conectar/desconectar ao gerente ou dono. Falta validar envio e recebimento com um número de teste controlado. Para preparar outro ambiente, use:

```powershell
supabase db push
supabase functions deploy whatsapp-evolution
supabase functions deploy whatsapp-evolution-hook --no-verify-jwt
supabase functions deploy team-invite
```

Mantenha `evolution_url` e `evolution_api_key` preenchidos em **Admin → Configurações do sistema**. A instância `evolution_instance` continua exclusiva dos avisos do IC Chat; cada empresa ganha uma instância própria automaticamente. A Evolution precisa aceitar chamadas HTTPS de saída para o endpoint do Supabase.

Os convites respeitam o limite de usuários do plano (Start 3, Pro 10 e Business sem limite configurado); o teste de 7 dias libera o limite do Pro. IA automática é liberada no teste, Pro e Business; Start não recebe respostas de IA. Instagram Direct, Messenger e API oficial da Meta continuam identificados como indisponíveis/em desenvolvimento.

### Cobrança e avisos

- Os planos Start (R$ 79), Pro (R$ 149) e Business (R$ 299) estão ativos no banco e correspondem aos preços exibidos no site.
- A migration `20261129112439_plan_entitlements.sql` alinha os textos dos planos e os créditos incluídos: Start 0, Pro 1.000 e Business 5.000 créditos de IA por mês. Os preços e limites de usuários/dispositivos não foram alterados.
- `create-checkout` e `mp-webhook` estão ativos. O token configurado no Super Admin está em **modo de produção** e a assinatura do webhook está preenchida. Não faça teste de checkout com essa credencial; use credenciais e ambiente de teste do Mercado Pago antes de simular uma compra.
- `resend_api_key` e `email_from` não estão configurados no painel do servidor. Avisos que dependem do Resend não podem ser considerados ativos até preencher e validar esses dois campos.

### Afiliados

- O Super Admin habilita um usuário existente em **Usuários → Afiliado**; o sistema cria um link individual com taxa inicial configurável de 10%.
- O cadastro por e-mail preserva o código do link; o Google OAuth tenta atribuir a indicação apenas à conta recém-criada.
- Cada pagamento de assinatura aprovado gera uma comissão pendente, registrada uma única vez. Estornos revertem comissões ainda pendentes.
- O repasse é manual e deve acontecer fora do IC Chat. O Super Admin só marca a comissão como paga depois de efetuar a transferência.
- **Admin → Afiliados** mostra parceiros, empresas indicadas, pagamentos e repasses. O usuário habilitado vê o próprio painel em **Programa de afiliados**.

## Cloudflare Pages

O projeto existente já está conectado ao GitHub e com implantação automática habilitada para a branch de produção `codex/supabase-vercel-setup`.

- Build Command: `npm run build:web`
- Build Output Directory: `apps/desktop/out/web`
- Root Directory: raiz do repositório

1. O build atual usa os valores públicos padrão definidos no frontend para Supabase e `https://www.icchat.com.br`; configure `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` ou `VITE_SITE_URL` em **Production** e **Preview** somente se precisar sobrescrever esses valores.
2. O painel atual tem `NODE_VERSION=22` e `ELECTRON_SKIP_BINARY_DOWNLOAD=1`. Não coloque `.env.local`, service role keys ou segredos OAuth no GitHub. A chave publishable pode ser usada no frontend e deve continuar protegida pelas políticas RLS do banco.
3. Um push para a branch de produção inicia a publicação. Acompanhe **Deployments** e só considere a atualização concluída quando o deployment estiver Ready e `https://www.icchat.com.br` abrir a aplicação atualizada.

O domínio raiz `icchat.com.br` ainda aponta para uma implantação Vercel desativada. Corrija-o separadamente para redirecionar a `www` ou associe-o ao Pages com um redirecionamento explícito; não considere esse erro resolvido apenas porque `www` está publicado.

## Verificação após publicar

1. Abra a landing page e confira os planos Start (R$ 79), Pro (R$ 149) e Business (R$ 299), conforme o roadmap do produto.
2. Crie uma conta de teste e confirme o login por e-mail e Google.
3. Confirme que uma nova conta recebe um período de avaliação de 7 dias e que a aplicação carrega dados pelo schema `ic_chat`.
4. Confirme o isolamento entre empresas com usuários de teste distintos antes de convidar clientes reais.
5. A página autenticada `/download` aponta para o instalador público da versão 0.6.3 no GitHub Releases. Ao publicar uma nova versão do Windows, atualize o link e o número exibido; não versione instaladores no repositório.

