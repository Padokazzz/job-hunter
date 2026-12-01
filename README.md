# Job Hunter

Ferramenta pessoal para coletar, organizar e analisar oportunidades de trabalho em tecnologia.

O sistema reúne vagas de diferentes fontes, normaliza os dados, remove duplicidades e calcula uma pontuação de compatibilidade com o perfil configurado. Um dashboard permite explorar oportunidades, acompanhar seu status e preparar materiais de candidatura.

**Princípio do projeto:** automatizar a pesquisa e a organização, sem retirar do candidato a decisão sobre onde e quando se candidatar. O sistema não envia candidaturas automaticamente.

## Interface

As capturas usam vagas e candidaturas fictícias.

![Visão geral no desktop com indicadores e vagas recomendadas por aderência](docs/images/visao-geral.png)

![Acompanhamento de candidaturas com etapa, próximo passo e prazo](docs/images/candidaturas.png)

<img src="docs/images/vagas-mobile.png" alt="Lista de vagas no celular com filtros, ações e navegação inferior" width="390" />

## Funcionalidades

- **Coleta multifonte:** integração com sete fontes, usando APIs, parsers e adaptadores específicos.
- **Normalização e deduplicação:** padronização dos dados e identificação de oportunidades repetidas.
- **Scoring configurável:** pontuação de 0 a 100 considerando tecnologias, senioridade, modelo de trabalho, idioma, localização e aderência ao currículo.
- **Dashboard:** busca, filtros, favoritos, status, relatórios e detalhes de cada oportunidade.
- **Análise de compatibilidade:** exibe motivos de aderência e pontos de atenção.
- **Candidatura assistida:** prepara cartas, mensagens e respostas para revisão.
- **Coleta agendada:** scheduler executa o processo periodicamente.
- **Execução containerizada:** ambiente com Docker Compose e PostgreSQL.

## Tecnologias

- TypeScript e Node.js
- Fastify
- Prisma ORM
- PostgreSQL
- Docker e Docker Compose
- Playwright e parsers para fontes que exigem extração de páginas
- Integrações MCP para fontes compatíveis

## Fluxo de processamento

```text
Fontes externas
      │
      ▼
Adaptadores de coleta
      │
      ▼
Normalização dos dados
      │
      ▼
Deduplicação
      │
      ▼
Motor de scoring
      │
      ├──────────────> Persistência
      │                     │
      ▼                     ▼
Relatórios              Dashboard
                            │
                            ▼
                  Preparação de candidatura
                            │
                            ▼
                    Revisão pelo usuário
```

A pontuação serve como apoio à triagem. Ela não representa uma garantia de compatibilidade ou de retorno em processos seletivos.

## Fontes de vagas

O projeto possui adaptadores para:

| Fonte | Estratégia |
| --- | --- |
| RemoteOK | API pública |
| Remotive | API pública |
| Jobicy | API pública |
| Programathor | Extração de páginas |
| GeekHunter | Automação de navegador |
| Gupy | Integração via MCP/API |
| Indeed | Integração via Bright Data, quando configurada |

A disponibilidade e o formato dos dados podem variar conforme cada serviço externo. Algumas integrações dependem de credenciais ou serviços de terceiros.

## Scoring

O motor calcula uma pontuação de compatibilidade de 0 a 100. Entre os critérios considerados estão:

- Compatibilidade de tecnologias.
- Modelo de trabalho.
- Senioridade.
- Experiência identificada na descrição.
- Localização.
- Requisitos de idioma.
- Informações adicionais da vaga.
- Correspondência com o currículo configurado.

As categorias e pesos são regras de triagem definidas no projeto, não uma avaliação objetiva do candidato nem uma previsão de contratação.

## Dashboard

- **Visão geral.** Veja indicadores e abra as vagas recomendadas pela aderência ao currículo.
- **Vagas.** Busque por cargo, empresa ou tecnologia, ordene por aderência ou data de descoberta e use os filtros avançados quando precisar. Por padrão, a descoberta mostra anúncios em português. **Incluir vagas em inglês** habilita o inglês neste navegador. **Inglês exigido** filtra o requisito da vaga. Anúncios cujo idioma não pôde ser identificado ficam de fora.
- **Registro de envio.** Clique em **Já me candidatei** na lista ou nos detalhes e informe a data, o canal e, se tiver, o link de confirmação. Ao salvar pela lista, você continua em **Vagas** com os filtros atuais. A vaga sai da descoberta por padrão e fica em **Candidaturas**. Use **Incluir já candidatadas** para vê-la também na lista.
- **Anúncios indisponíveis.** Use **Marcar inválida** se o anúncio foi removido ou o link deixou de funcionar. A vaga sai da lista e das recomendações. Em **Ver indisponíveis**, use **Restaurar vaga** para desfazer. Candidaturas registradas mantêm sua etapa de acompanhamento.
- **Candidaturas.** Filtre por vaga, empresa, etapa ou data de envio. Atualize a etapa e registre o próximo passo e seu prazo na tabela. A ordenação padrão prioriza os prazos mais próximos.
- **Celular.** A navegação principal fica na barra inferior, e as listas de vagas e candidaturas aparecem em cartões com suas ações.

### Tecnologias para desenvolver

Em **Tecnologias**, compare o currículo ativo com as vagas disponíveis que atingem a aderência mínima escolhida. O gráfico mostra quantas vagas mencionam cada tecnologia que o sistema ainda não identificou no PDF e a proporção sobre todas as vagas analisadas.

O recorte inicial usa vagas encontradas nos últimos 90 dias com aderência de pelo menos 55 pontos e respeita o filtro de idioma do painel. Ao selecionar uma barra, você vê até três anúncios de exemplo, priorizados pela aderência. Uma menção pode ser requisito ou diferencial, e a leitura automática pode deixar de reconhecer grafias fora do catálogo.

### Ranking por currículo

O ranking usa o PDF ativo em **Configuração**. Sem currículo ativo no banco, o coletor lê o único PDF em `curriculo/`, uma pasta ignorada pelo Git e montada em modo somente leitura no coletor Docker. A correspondência entre as tecnologias detectadas vale até 70 dos 100 pontos.

Para recalcular as vagas já salvas no Docker, com o coletor em execução:

```bash
docker compose exec scheduler npm run run -- --rerank
```

Fora do Docker, execute `npm run run -- --rerank` com a conexão do projeto configurada. O recálculo usa as vagas armazenadas no banco.

## Candidaturas e controle humano

O fluxo padrão é manual:

1. O sistema coleta e classifica as oportunidades.
2. O usuário analisa as vagas no dashboard.
3. O usuário escolhe quais materiais deseja preparar.
4. O sistema gera rascunhos e respostas de apoio.
5. O usuário revisa, ajusta e realiza o envio fora do sistema.
6. O usuário registra o envio e acompanha a etapa, o próximo passo e seu prazo no painel.

A opção `AUTO_PREPARE`, quando habilitada, pode preparar materiais para vagas que atendam aos critérios configurados. Ela não autoriza o envio automático de candidaturas.

O projeto não tem como objetivo contornar CAPTCHA, autenticação multifator ou mecanismos anti-bot.

## Painel multiusuário

Cada pessoa cria uma conta com e-mail e senha, envia um PDF com texto selecionável de até 5 MB e pode substituir, exportar ou excluir o arquivo pela interface. A exportação baixa o PDF original. O painel extrai texto das primeiras 20 páginas e ordena até 50 recomendações por coincidência de termos com títulos e descrições. A pontuação é uma estimativa textual e depende dos idiomas e das vagas disponíveis nas fontes.

O catálogo atualiza a cada seis horas no Docker. No painel, **Coletar vagas agora** solicita uma atualização manual. Salvar um currículo recalcula as recomendações com o catálogo disponível e solicita uma coleta em segundo plano. O catálogo compartilhado executa uma coleta por vez, com intervalo mínimo de cinco minutos entre inícios. Quando a coleta termina, o painel atualiza as recomendações. O Jobicy oferece vagas remotas de várias áreas. Para habilitar buscas adicionais na Gupy, configure `CATALOG_GUPY_TERMS` com os termos públicos usados pelo coletor. Os currículos e os dados da conta ficam no PostgreSQL e o ranking roda localmente.

O bot e o painel individuais continuam disponíveis com `npm run run` e `npm run dashboard:legacy`, respectivamente. O painel individual deve ser usado apenas em loopback. Contas novas começam sem dados. Quem já usava o painel individual pode enviar seu PDF para a nova conta.

## Executar com Docker

Copie `.env.example` para `.env` e defina `POSTGRES_PASSWORD`. Execute:

```bash
docker compose up --build -d
```

Abra [o painel local](http://localhost:3000). Veja os logs com `docker compose logs -f dashboard scheduler`. Para executar uma atualização manual, use `docker compose --profile run-bot run --rm bot`.

Para expor o painel, use um proxy HTTPS com `PUBLIC_ORIGIN` igual à origem pública e preserve o cabeçalho `Host`. Mantenha a porta interna em loopback, aplique limites de requisição por cliente no proxy e configure backup com acesso restrito, incluindo os PDFs. O limite de login da aplicação é local ao processo e usa o endereço da conexão. Atrás de proxy, clientes podem compartilhar esse limite.

Ao usar Supabase, desabilite a Data API para este banco dedicado ou restrinja o acesso às tabelas antes de executar `npm run db:push`. A conexão Prisma deve usar um papel de servidor e suas credenciais devem ficar no backend. Para instalações existentes, mantenha um backup antes de aplicar mudanças de schema.

## Configuração

As principais variáveis documentadas no projeto incluem:

| Variável | Uso |
| --- | --- |
| `CANDIDATE_NAME` | Nome utilizado na preparação de materiais. |
| `CANDIDATE_EMAIL` | Email utilizado na preparação de materiais. |
| `POSTGRES_PASSWORD` | Senha do PostgreSQL. |
| `DASHBOARD_PORT` | Porta publicada pelo dashboard. |
| `BRIGHTDATA_API_TOKEN` | Credencial opcional para a integração com Indeed. |
| `OPENAI_API_KEY` | Variável reservada. O ranking atual é determinístico. |
| `AUTO_PREPARE` | Habilita a preparação automática segundo as regras configuradas. |
| `DATABASE_URL` | String de conexão com o banco. |
| `JOBHUNTER_DB_CONFIRMED` | Confirmação exigida pela configuração de banco do projeto. |

Consulte o `.env.example` para os nomes e formatos esperados. Não compartilhe nem versione credenciais reais.

## Desenvolvimento

Com Node.js instalado, os comandos disponíveis incluem:

| Comando | Descrição |
| --- | --- |
| `npm run dev` | Executa o processo de coleta. |
| `npm run dashboard` | Inicia o painel multiusuário. |
| `npm run dashboard:legacy` | Inicia o painel individual em loopback. |
| `npm run collect:catalog` | Atualiza o catálogo multiusuário. |
| `npm test` | Executa os testes. |
| `npm run db:push` | Aplica o schema ao banco. |
| `npm run db:generate` | Gera o cliente Prisma. |
| `npm run prisma:studio` | Abre o Prisma Studio. |

A configuração local pode exigir as mesmas variáveis de ambiente usadas pelo Docker.

## Testes

Execute:

```bash
npm test
```

A suíte existente cobre áreas como:

- Pontuação e classificação.
- Normalização de atributos e detecção do idioma dos anúncios.
- Filtros.
- Deduplicação.
- Adaptadores e parsers de fontes.
- Preparação de candidaturas e regras de execução.

## Estrutura principal

```text
bot/
├── src/
│   ├── main.ts
│   ├── config/
│   ├── shared/
│   ├── jobs/
│   ├── sources/
│   ├── scoring/
│   ├── applications/
│   ├── mcp/
│   ├── dashboard/
│   └── report/
├── public/
├── prisma/
├── scripts/
├── docs/images/
└── tests/
```

## Banco de dados e execução

O ambiente Docker utiliza PostgreSQL. O projeto também documenta a possibilidade de utilizar PostgreSQL gerenciado, como Supabase, por meio de uma string de conexão configurada no ambiente.

Antes de utilizar um banco externo, revise as instruções e o schema apropriado no repositório. Nunca use dados sensíveis reais em ambientes de teste sem necessidade.

## Limitações

- Fontes externas podem mudar suas APIs, HTML, limites ou políticas de acesso.
- A qualidade da pontuação depende das informações disponíveis na descrição da vaga e do perfil configurado.
- A coleta não garante que todas as vagas disponíveis serão encontradas.
- A preparação de candidatura exige revisão humana antes do envio.

## Licença

MIT

## Piloto gratuito com Render e Supabase

1. Crie um projeto **Free dedicado** no Supabase. Desabilite a **Data API** nas configurações do projeto antes de criar as tabelas. Em **Connect**, copie a URI do **Session pooler** e configure-a em `DATABASE_URL` com `sslmode=require&sslaccept=strict`. Use o usuário proprietário do schema para esse piloto. No terminal local, com a URI no ambiente, rode `npm run db:push`. No SQL Editor execute [private-tables.sql](prisma/supabase/private-tables.sql) para habilitar RLS e revogar os acessos públicos às tabelas privadas.
2. Em **Authentication → Providers → Email**, habilite cadastro e **Confirm email**. O remetente padrão do Supabase só entrega para membros do projeto. Configure um SMTP transacional próprio em **Authentication → SMTP Settings**. Você pode usar uma cota gratuita de um provedor com domínio já verificado ou, em um piloto de baixo volume, testar uma conta Gmail dedicada e elegível com verificação em duas etapas e senha de app (`smtp.gmail.com:587`; nunca a senha principal). O SMTP fica no Supabase. Use o template **Confirm signup** com um código, por exemplo `<p>Seu código do Job Hunter é <strong>{{ .Token }}</strong>.</p>`. Desative o rastreamento de e-mails transacionais nesse fluxo, quando disponível.
3. No Render, crie um **Blueprint** a partir do repositório e selecione `feature/multiusuario`. O manifesto cria somente o serviço web **Free**. Informe `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` e `RESUME_ENCRYPTION_KEY`. Gere a última com `openssl rand -hex 32`, guarde-a em um cofre separado e mantenha uma cópia recuperável. O Render fornece o domínio HTTPS e a porta. Mantenha os segredos fora do Git e das conversas.
4. Configure o domínio HTTPS do Render como **Site URL** no Supabase. Confirme que o cadastro bloqueia o acesso antes da confirmação e que o código chega a um endereço fora da equipe. Teste upload, exportação e exclusão com duas contas.
5. Faça backups do banco com acesso restrito e teste a restauração. O Free do Supabase não inclui backups automáticos para o operador. O PDF, o nome do arquivo e o texto extraído são criptografados pelo aplicativo; preserve a chave para restaurar os currículos. O e-mail continua armazenado para identificação da conta. Configure MFA nos painéis administrativos.

O ambiente gratuito pode entrar em espera por inatividade, e o espaço do banco e o volume de e-mails são limitados. Nesse deploy a coleta ocorre por upload ou pelo botão do site. O agendamento periódico continua disponível pelo Docker. A confirmação da conta usa e-mail. A modalidade SMS requer um provedor separado e pode gerar cobrança.

O painel público exige o provedor de identidade e uma chave de criptografia. Para migrar contas criadas anteriormente em modo local, confirme os novos cadastros e reenvie os PDFs. O piloto usa um banco novo; contas locais antigas e seus currículos precisam de uma migração planejada caso se deseje reaproveitá-los.
