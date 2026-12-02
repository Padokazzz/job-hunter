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

A tela **Criar conta** pede e-mail, senha de pelo menos oito caracteres e confirmação da senha. A entrada pelo Google fica disponível quando o OAuth estiver configurado. Cada pessoa pode enviar um PDF com texto selecionável de até 5 MB, ativar versões do seu histórico, exportar ou excluir arquivos. O painel conserva o currículo ativo e até dez versões anteriores. A exportação baixa o PDF original. O painel extrai texto das primeiras 20 páginas e ordena até 50 recomendações por coincidência de termos com títulos e descrições. A pontuação é uma estimativa textual e depende dos idiomas e das vagas disponíveis nas fontes.

O catálogo atualiza a cada seis horas no Docker. No painel, **Coletar vagas agora** solicita uma atualização manual. Salvar um currículo recalcula as recomendações com o catálogo disponível e solicita uma coleta em segundo plano. O catálogo compartilhado executa uma coleta por vez, com intervalo mínimo de cinco minutos entre inícios. Quando a coleta termina, o painel atualiza as recomendações. O catálogo inclui Jobicy, Remote OK, Programathor, GeekHunter, Gupy e Remotive. A Gupy busca em várias áreas por padrão, com termos públicos que podem ser substituídos por `CATALOG_GUPY_TERMS`. O Indeed entra na coleta quando `BRIGHTDATA_API_TOKEN` está configurado. As vagas da Remotive também ficam disponíveis sem cadastro em `/vagas/remotive`, com crédito e link à fonte original. Os currículos e os dados da conta ficam no PostgreSQL e o ranking roda localmente.

Vagas com prazo vencido ou encerramento confirmado ficam fora das recomendações. Para a Gupy, a data sem horário vale até o fim do dia no horário de Brasília. O catálogo verifica em lote o status do Jobicy durante a coleta, com intervalo mínimo de uma hora por vaga. Quando a fonte não informa prazo nem confirma encerramento, a recomendação depende da atualização das informações da fonte. Use **Já me candidatei** depois de se candidatar. A vaga permanece no histórico privado **Candidaturas** mesmo após o encerramento, com suas etapas e próximos passos.

O bot e o painel individuais continuam disponíveis com `npm run run` e `npm run dashboard:legacy`, respectivamente. O painel individual deve ser usado apenas em loopback. Contas novas começam sem dados. Quem já usava o painel individual pode enviar seu PDF para a nova conta.

## Executar com Docker

Copie `.env.example` para `.env` e defina `POSTGRES_PASSWORD`. Execute:

```bash
docker compose up --build -d
```

Abra [o painel local](http://localhost:3000). Veja os logs com `docker compose logs -f dashboard scheduler`. Para executar uma atualização manual, use `docker compose --profile run-bot run --rm bot`.

Para expor o painel, use um proxy HTTPS com `PUBLIC_ORIGIN` igual à origem pública e preserve o cabeçalho `Host`. Mantenha a porta interna em loopback, aplique limites de requisição por cliente no proxy e configure backup com acesso restrito, incluindo os PDFs. O limite de autenticação é de 20 tentativas por IP e o de login é de 5 por conta em 15 minutos. No Render, o IP vem do cabeçalho gerenciado pela borda. Os contadores são locais ao processo e reiniciam junto com o serviço. A recuperação limita o envio a um e-mail por endereço a cada minuto.

Ao usar Supabase, desabilite a Data API para este banco dedicado ou restrinja o acesso às tabelas antes de executar `npm run db:push`. A conexão Prisma deve usar um papel de servidor e suas credenciais devem ficar no backend. Para instalações existentes, mantenha um backup antes de aplicar mudanças de schema.

## Configuração

As principais variáveis documentadas no projeto incluem:

| Variável | Uso |
| --- | --- |
| `CANDIDATE_NAME` | Nome utilizado na preparação de materiais. |
| `CANDIDATE_EMAIL` | Email utilizado na preparação de materiais. |
| `POSTGRES_PASSWORD` | Senha do PostgreSQL. |
| `DASHBOARD_PORT` | Porta publicada pelo dashboard. |
| `BRIGHTDATA_API_TOKEN` | Token da API Bright Data com acesso ao MCP. O Indeed usa `web_fetch` e consulta de busca pública como alternativa. |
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

## Piloto gratuito com Render, Neon e Firebase

1. Crie um projeto **Free dedicado** no Neon, com Data API desativada. Use uma branch de teste para validar o schema antes da branch de produção. Em **Connect**, copie a URI direta do proprietário e forneça-a ao comando `npm run db:push` como `DATABASE_URL`. Use TLS com validação de certificado (`sslmode=require&sslaccept=strict`).
2. Na branch de produção, depois de aplicar o schema, conecte-se pelo `psql` com a mesma URI direta e execute `\i prisma/neon/runtime-role.sql` seguido de `\password jobhunter_app`. Use uma senha forte. No Render, use a URI **com pool** do papel `jobhunter_app`, com TLS e validação de certificado. Reserve a URI do proprietário para alterações de schema e backups. Em uma instalação existente, depois de atualizar o schema, execute novamente o SQL de permissões antes de atualizar o serviço. A senha existente pode ser mantida.
3. No Firebase, mantenha o projeto no plano **Spark** e habilite **Authentication → Sign-in method → Email/Password**. Em **Project settings**, registre um app Web e copie o valor de `apiKey`. O Firebase envia os links de confirmação pelo remetente padrão. O usuário abre o link e volta ao Job Hunter para entrar. Se precisar reenviar o link, informa o e-mail e a senha no painel e usa **Reenviar link**. Em **Authentication → Settings → Password policy**, ajuste o comprimento mínimo para **8** e verifique se o modo de aplicação da política corresponde ao que você quer exigir.
4. No Render, crie um **Blueprint** a partir do repositório e selecione `feature/multiusuario`. O manifesto cria um serviço web **Free**. Informe `DATABASE_URL`, `FIREBASE_WEB_API_KEY` e `RESUME_ENCRYPTION_KEY`. Gere a última com `openssl rand -hex 32` e mantenha uma cópia protegida fora do banco. O Render fornece o domínio HTTPS e a porta. O Blueprint deste repositório usa `https://jobhunter.thecodefy.com` em `PUBLIC_ORIGIN`. Para usar outro domínio, verifique-o no Render e atualize `PUBLIC_ORIGIN`. O endereço padrão do Render redireciona para o domínio principal.
5. Teste com dois e-mails reais. Confirme que o login fica bloqueado antes da verificação e que cada conta acessa apenas seus próprios dados. Faça backups restritos com a conexão direta e teste a restauração com a chave de criptografia. Configure MFA nos painéis administrativos.

Custos dependem de manter Render e Neon no plano Free e Firebase no Spark. Os serviços podem pausar ou atingir suas franquias. O Firebase limita os envios de e-mail e exige o plano Blaze para SMS real. Nesse deploy a coleta ocorre por upload ou pelo botão do site. O agendamento periódico continua disponível pelo Docker.

O PDF, o nome do arquivo e o texto extraído são criptografados pelo aplicativo. O e-mail continua armazenado para identificação da conta. O piloto usa um banco novo. Caso já existam usuários no modo local ou no cadastro anterior, planeje a migração antes de apontar o novo provedor para um banco que já contém dados.

### Recuperação de senha

Na tela de login, **Esqueci minha senha** solicita o e-mail nativo do Firebase. A mensagem inclui um link com código de uso único. A pessoa pode copiar o link inteiro ou o código para **Recuperar senha**, validar o código e informar a nova senha. O site usa a chave Firebase já configurada e não precisa de SMTP próprio. Quando a troca é concluída pelo Job Hunter, as sessões do painel são encerradas.

### Entrada pelo Google

1. No mesmo projeto usado por `FIREBASE_WEB_API_KEY`, habilite **Authentication → Sign-in method → Google**. Use o cliente OAuth do tipo **Aplicativo da Web** configurado para o provedor Google.
2. No Google Cloud, adicione `https://SEU-DOMÍNIO/api/auth/google/callback` aos **URIs de redirecionamento autorizados** do cliente. No Firebase, inclua o domínio do site em **Authentication → Settings → Authorized domains**.
3. Configure `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` no ambiente do Render. O botão aparece quando os dois valores estão configurados e o Firebase está ativo. Mantenha o segredo fora do Git. Confirme que o Google OAuth permite o público pretendido. Uma configuração em teste exige usuários de teste cadastrados no Google Cloud.
4. Antes de publicar esta versão, aplique o schema com a conexão direta do proprietário e execute novamente `prisma/neon/runtime-role.sql` para conceder ao aplicativo somente acesso às novas tabelas necessárias. O painel usa as contas e currículos já cadastrados no multiusuário. O histórico do Docker antigo usa outro banco e exige uma migração explícita por conta.
