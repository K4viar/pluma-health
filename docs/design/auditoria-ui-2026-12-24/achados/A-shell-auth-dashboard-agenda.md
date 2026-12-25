# Auditoria UI (unslop) — Área A: Shell, autenticação, cofre, dashboard e agenda

- Snapshot: `dev` `bad2f74` (24/12/2026), somente leitura de código.
- Régua: `guia-ui-unslop.md`, regras #1–#10. Segurança clínica/cofre vence
  estética: texto de consequência irreversível e destaque de
  gravação/offline/alerta foram tratados como exceção legítima.
- Escopo: shell/sidebar/header/palette/popover de status, gate do cofre,
  login/setup/pareamento/Google, cofre nativo `/vault`, dashboard `/` e
  agenda `/agenda` (Lista/Dia/Semana/Mês, editor, waitlist, sugestões,
  conflitos). Arquivos em `apps/web/src` citados por caminho relativo a essa
  pasta, salvo indicação contrária.
- **Estados enumerados e auditados: 112 agrupados** (78 shell/auth/cofre +
  34 dashboard/agenda; sub-estados de status/formulário dentro de cada linha
  elevam o total de estados distintos para ~130).
- **Achados: 50 — 8 alta, 28 média, 14 baixa.**
- Nota de método: o mapa `docs/architecture/app-ui-graph.md` está defasado em
  pontos desta área (não há alerts popover no shell; arquivos foram
  reorganizados) — a auditoria seguiu o código, não o mapa.

## 1. Estados implementados

### Shell, autenticação e cofre — 78 estados

| #   | Estado                                                                                   | Onde aparece                                            | Auditado                                    |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------- |
| E1  | Gate: chave de recuperação pendente de confirmação                                       | `vault-access-gate.tsx:208`                             | sim                                         |
| E2  | Gate: acesso bloqueado, removendo dados privados                                         | `vault-access-gate.tsx:222`                             | sim                                         |
| E3  | Gate: offline / frozen / erro de ambiente / erro de status do cofre (mesma tela)         | `vault-access-gate.tsx:232`                             | sim                                         |
| E4  | Gate: verificando cofre (ambiente/status pendente)                                       | `vault-access-gate.tsx:251`                             | sim                                         |
| E5  | Gate: restaurando o cofre                                                                | `vault-access-gate.tsx:261`                             | sim                                         |
| E6  | Cofre `managed` (hospedado) indisponível, sem ação                                       | `native-vault/access-form.tsx:207`                      | sim                                         |
| E7  | Onboarding do cofre (uninitialized): perfil + senha mestra + acesso rápido               | `access-form.tsx:227`                                   | sim                                         |
| E8  | Onboarding: senhas divergentes / PIN inválido / erro de criação / criando                | `access-form.tsx:366,408,428,444`                       | sim                                         |
| E9  | Recibo da chave de recuperação (copiar/exportar/imprimir/confirmar)                      | `access-form.tsx:116`                                   | sim                                         |
| E10 | Recibo: copiado / erro ao copiar / confirmar desabilitado                                | `access-form.tsx:146,175,192`                           | sim                                         |
| E11 | Cofre trancado: desbloqueio por senha mestra                                             | `access-form.tsx:567`                                   | sim                                         |
| E12 | Cofre trancado: recuperação com chave + nova senha mestra                                | `access-form.tsx:598`                                   | sim                                         |
| E13 | Cofre trancado: botão desbloqueio pelo SO (trancado manualmente)                         | `access-form.tsx:552`                                   | sim                                         |
| E14 | Cofre trancado: auto-desbloqueio pelo SO em andamento (tela cheia)                       | `access-form.tsx:503,529`                               | sim                                         |
| E15 | Cofre trancado: verificando (pending de qualquer método)                                 | `access-form.tsx:529`                                   | sim                                         |
| E16 | Cofre trancado: erro de senha/chave/SO (mensagem crua)                                   | `access-form.tsx:587,642`                               | sim                                         |
| E17 | Cofre indisponível: metadados ausentes/corrompidos (fail-closed, sem ação)               | `access-form.tsx:515`                                   | sim                                         |
| E18 | Sessão: carregando sessão (spinner tela cheia)                                           | `app-shell.tsx:79,101`                                  | sim                                         |
| E19 | Sessão: não autenticado em rota privada → redirect `/login`                              | `app-shell.tsx:92`                                      | sim                                         |
| E20 | Sessão: autenticado em rota pública → redirect `/`                                       | `app-shell.tsx:96`                                      | sim                                         |
| E21 | Rotas públicas sem shell (`/login`, `/setup`, `/pairing`)                                | `app-shell.tsx:64,114`                                  | sim                                         |
| E22 | Shell clínico completo (sidebar + header + outlet)                                       | `app-shell.tsx:319`                                     | sim                                         |
| E23 | Layout MedCalc (header reduzido, sem lock/status)                                        | `app-shell.tsx:783`                                     | sim                                         |
| E24 | Layout de impressão (header reduzido)                                                    | `app-shell.tsx:826`                                     | sim                                         |
| E25 | Captura móvel com token: bypass total do shell/gate                                      | `router.tsx:143`                                        | sim (conteúdo da captura é de outra frente) |
| E26 | NotFound dentro do shell                                                                 | `router.tsx:404`                                        | sim                                         |
| E27 | NotFound do módulo cofre nativo                                                          | `router.tsx:431`                                        | sim                                         |
| E28 | Rota lazy carregando: `PageSkeleton` genérico                                            | `router.tsx:458`, `page-skeleton.tsx:4`                 | sim                                         |
| E29 | Rotas MedCalc pendentes: mesmo `PageSkeleton`                                            | `router.tsx:259,269,280`                                | sim                                         |
| E30 | `ListSkeleton` (usado por agenda/pacientes/pendências/auditoria/biblioteca)              | `page-skeleton.tsx:29`                                  | sim (só a primitiva)                        |
| E31 | Sidebar expandida / recolhida (ícones, tooltips)                                         | `app-shell.tsx:321,538`                                 | sim                                         |
| E32 | Sidebar por papel: admin / clinician / viewer (links e "Novo" filtrados)                 | `app-shell.tsx:469,527`, `command-palette.tsx:36,75`    | sim                                         |
| E33 | Menu "Novo" (dropdown de criação rápida) / vazio p/ viewer                               | `app-shell.tsx:475`                                     | sim                                         |
| E34 | Menu do usuário (configurações, performance, ajuda, locks)                               | `app-shell.tsx:552`                                     | sim                                         |
| E35 | Drawer de navegação móvel                                                                | `app-shell.tsx:613`                                     | sim                                         |
| E36 | Diálogo de Ajuda rápida (4 grupos de atalhos)                                            | `app-shell.tsx:648`                                     | sim                                         |
| E37 | Palette: query vazia (páginas/ações/preferências)                                        | `command-palette.tsx:181`                               | sim                                         |
| E38 | Palette: buscando pacientes (debounce/fetch)                                             | `command-palette.tsx:235,340`                           | sim                                         |
| E39 | Palette: erro de busca de pacientes / nenhum resultado                                   | `command-palette.tsx:352`                               | sim                                         |
| E40 | Palette: resultados de pacientes / sem permissão `records:read`                          | `command-palette.tsx:163,190`                           | sim                                         |
| E41 | Header: status conectado/pendente/offline/gravando (ponto + rótulo)                      | `header-status-bar.tsx:353`                             | sim                                         |
| E42 | Popover de status: seção conexão (badge, origem, cofre, auto-bloqueio)                   | `header-status-bar.tsx:107`                             | sim                                         |
| E43 | Popover de status: seção microfone (5 estados: gravando/transição/conectado/modo/ocioso) | `header-status-bar.tsx:214`                             | sim                                         |
| E44 | Popover: reconectar (só quando não conectado) / QR / configurações                       | `header-status-bar.tsx:181`                             | sim                                         |
| E45 | Modal conectar celular (QR): verificando endereços                                       | `settings/connect-qr-card.tsx:134`                      | sim                                         |
| E46 | Modal QR: só local (sem rota) com aviso + link de configuração                           | `connect-qr-card.tsx:150`                               | sim                                         |
| E47 | Modal QR: gerar token / gerando / QR + link + copiar / erro                              | `connect-qr-card.tsx:199,228,287,293`                   | sim                                         |
| E48 | Header: bloquear sessão (normal / bloqueando) + Ctrl+L + auto-bloqueio por inatividade   | `header-status-bar.tsx:522`, `app-shell.tsx:240,257`    | sim                                         |
| E49 | Trancar cofre (menu, só admin e não-managed) / trancando / erro sem UI                   | `app-shell.tsx:290,602`                                 | sim                                         |
| E50 | Toasts (provider no shell/print; conteúdo vem de outras frentes)                         | `app-shell.tsx:127,143`, `packages/ui/.../toast.tsx:29` | parcial (primitiva)                         |
| E51 | Chrome desktop: faixa arrastável, selo "Remoto", borda de resize                         | `desktop-window-chrome.tsx:18,28,38`                    | sim                                         |
| E52 | Login: primeiro acesso (needsSetup) → cadastrar administrador                            | `auth/login-page.tsx:79`                                | sim                                         |
| E53 | Login: carregando acesso/perfis                                                          | `login-page.tsx:110,212`                                | sim                                         |
| E54 | Login: identificador + senha (lista oculta na rede)                                      | `login-page.tsx:112`                                    | sim                                         |
| E55 | Login: seleção de perfil (>1, radio) / perfil único (cartão)                             | `login-page.tsx:155,198`                                | sim                                         |
| E56 | Login: PIN rápido / senha do perfil / alternar método                                    | `login-page.tsx:226,260,289`                            | sim                                         |
| E57 | Login: PIN removido após 5 tentativas / tentativas restantes                             | `login-page.tsx:216,246`                                | sim                                         |
| E58 | Login: erro de PIN/senha / entrando (botão desabilitado)                                 | `login-page.tsx:143,251,278`                            | sim                                         |
| E59 | Google: ausente (sem capability/suporte) / carregando ambiente                           | `auth/google-sign-in.tsx:177`                           | sim                                         |
| E60 | Google web: botão / retorno `?google=failed`                                             | `google-sign-in.tsx:179,186`                            | sim                                         |
| E61 | Google Electron: abrindo navegador / aguardando autorização / cancelar / novo link       | `google-sign-in.tsx:224`                                | sim                                         |
| E62 | Google: erro / expirado / vínculo falhou                                                 | `google-sign-in.tsx:131,145,153`                        | sim                                         |
| E63 | "Esqueci minha senha" fechado/aberto (comando de recuperação)                            | `auth/password-recovery-help.tsx:1`                     | sim                                         |
| E64 | Setup: formulário administrador / senhas divergentes / erro / criando                    | `auth/setup-page.tsx:43,102,107,115`                    | sim                                         |
| E65 | Pareamento: sem bundle (colar link + token + nome)                                       | `auth/pairing-page.tsx:148`                             | sim                                         |
| E66 | Pareamento: com bundle / botão app Android / rotas salvas (badges)                       | `pairing-page.tsx:80,88`                                | sim                                         |
| E67 | Pareamento: validando / erro de link / erro de token                                     | `pairing-page.tsx:175,196,201`                          | sim                                         |
| E68 | Pareamento: sucesso (token ou só rota) com 2 CTAs de entrada                             | `pairing-page.tsx:117`                                  | sim                                         |
| E69 | Cofre nativo `/vault`: offline/erro de transporte/servidor indisponível + tentar de novo | `native-vault/layout.tsx:182`                           | sim                                         |
| E70 | Cofre nativo: bloqueando cofre / encerrando sessão                                       | `layout.tsx:200`                                        | sim                                         |
| E71 | Cofre nativo: conectando / restaurando / verificando configuração / verificando sessão   | `layout.tsx:211,220,238,249`                            | sim                                         |
| E72 | Cofre nativo: criar administrador inicial (sem confirmação de senha)                     | `layout.tsx:289`                                        | sim                                         |
| E73 | Cofre nativo: login (identificador / perfis-botão / PIN / senha)                         | `layout.tsx:381`                                        | sim                                         |
| E74 | Cofre nativo: shell variante native + botão "Trancar cofre" no header                    | `layout.tsx:261`, `app-shell.tsx:150`                   | sim                                         |
| E75 | Cofre nativo: erro ao trancar (banner fixo inferior, sem dispensar)                      | `layout.tsx:277`                                        | sim                                         |
| E76 | ConfirmDialog fechado/aberto primário/perigo/pending                                     | `confirm-dialog.tsx:22`                                 | sim                                         |
| E77 | Confirm via hook (promise, sem estado pending)                                           | `confirm-dialog.tsx:64`                                 | sim                                         |
| E78 | Sem permissão: link some da sidebar/palette, mas rota direta não é barrada no shell      | `command-palette.tsx:99`, `app-shell.tsx:527`           | sim                                         |

Estados **não implementados** (ausência relevante, citada nos achados): erro de
sessão/perfis com retry (A-01/A-02), aviso prévio do auto-bloqueio (A-11 nota),
erro visível ao bloquear sessão/trancar cofre no shell clínico (A-06), estado
"QR expirado" (A-23), ação de saída nos becos do cofre (A-04).

### Dashboard (`/`) e Agenda (`/agenda`) — 34 estados agrupados

| #     | Estado                                                                                                                        | Onde aparece                                                       | Auditado |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------- |
| D-E1  | Dashboard: carregando (skeleton de bloco único)                                                                               | `dashboard/dashboard-page.tsx:80-84`                               | sim      |
| D-E2  | Dashboard: erro ao carregar agenda + tentar novamente                                                                         | `dashboard-page.tsx:43-55`                                         | sim      |
| D-E3  | Dashboard: fila de hoje com itens (agendado/em atendimento/concluído/cancelado/faltou)                                        | `dashboard/today-queue.tsx:74-136`                                 | sim      |
| D-E4  | Dashboard: linha atrasada (badge) / próxima (badge + destaque)                                                                | `today-queue.tsx:77-78,112-113`                                    | sim      |
| D-E5  | Dashboard: 5 filtros de status com contagem                                                                                   | `today-queue.tsx:8-14,52-72`                                       | sim      |
| D-E6  | Dashboard: vazio do dia / vazio do filtro                                                                                     | `today-queue.tsx:138-142`                                          | sim      |
| D-E7  | Dashboard: sem `clinical:write` (sem formulário, sem ações)                                                                   | `dashboard-page.tsx:87-104`                                        | sim      |
| D-E8  | Dashboard: onboarding de recursos locais (preparar/instalando/ativar/dispensado)                                              | `dashboard/local-resource-onboarding.tsx:21-79`                    | sim      |
| D-E9  | Dashboard: formulário "Novo horário" permanente (busca de paciente, selecionado, conflito, erro, salvando, sucesso com reset) | `dashboard/appointment-form.tsx:28-113`                            | sim      |
| D-E10 | Dashboard/agenda: erro ao iniciar atendimento / mudar status                                                                  | `today-queue.tsx:144-153`, `agenda/agenda-list.tsx:183-192`        | sim      |
| D-E11 | Agenda Lista: próximos horários / dia filtrado (`?date=`) + "Ver próximos"                                                    | `agenda/index.tsx:73,191-204`, `agenda/agenda-filters.tsx:91-100`  | sim      |
| D-E12 | Agenda Dia / Semana / Mês (grade, linha do agora, fora do horário)                                                            | `agenda/calendar-grid.tsx`, `agenda/calendar-day.tsx`              | sim      |
| D-E13 | Agenda: carregando (ListSkeleton em qualquer visão)                                                                           | `agenda/index.tsx:187-190`                                         | sim      |
| D-E14 | Agenda: erro na Lista / erro no calendário / erro de bloqueios-feriados                                                       | `agenda-list.tsx:85-98`, `index.tsx:205-218`                       | sim      |
| D-E15 | Agenda: vazio do filtro                                                                                                       | `agenda-list.tsx:160`                                              | sim      |
| D-E16 | Agenda: paginação Anterior/Próxima (30/página)                                                                                | `agenda-list.tsx:162-182`                                          | sim      |
| D-E17 | Agenda: filtros visão/período/Hoje/profissionais/status                                                                       | `agenda/agenda-filters.tsx:36-131`                                 | sim      |
| D-E18 | Agenda: blocos Google (lista), conflito Google na linha/chip, feriado, bloqueio                                               | `agenda-list.tsx:73-84,138-142`, `calendar-day.tsx:89-111,165-183` | sim      |
| D-E19 | Agenda: popover de inspeção do compromisso (calendário)                                                                       | `index.tsx:231-256`, `agenda/appointment-popover.tsx`              | sim      |
| D-E20 | Ações da linha: Atender/Retomar, Vincular paciente, Remarcar, Faltou, Cancelar, Desfazer status                               | `agenda/appointment-actions.tsx:171-249`                           | sim      |
| D-E21 | Editor inline: vincular/remarcar (busca paciente, selecionado, conflito, salvando, erro)                                      | `agenda/appointment-editor.tsx:144-269`                            | sim      |
| D-E22 | Formulário inline de motivo da falta/cancelamento (confirmar desabilitado <3 chars)                                           | `appointment-actions.tsx:251-280`                                  | sim      |
| D-E23 | Novo agendamento (drawer): manual, sugestões, slot selecionado, sem slot, erro de slots                                       | `agenda/new-appointment.tsx:188-398`                               | sim      |
| D-E24 | Novo agendamento: conflito de agenda + motivo do encaixe + confirmação                                                        | `agenda/schedule-review.tsx:48-115`                                | sim      |
| D-E25 | Novo agendamento via rota com paciente: carregando/erro do paciente                                                           | `index.tsx:274-282`                                                | sim      |
| D-E26 | Novo agendamento vindo da waitlist: salvo/atualizando lista/erro ao atualizar                                                 | `new-appointment.tsx:168-186`                                      | sim      |
| D-E27 | Cadastro de paciente aberto de dentro do drawer de agendamento (portal)                                                       | `agenda/schedule-controls.tsx:175-190`                             | sim      |
| D-E28 | Busca de paciente (picker): buscando/resultados/nenhum/erro/selecionado                                                       | `schedule-controls.tsx:95-193`                                     | sim      |
| D-E29 | Lista de espera (drawer): carregando/vazio/erro/lista por status                                                              | `agenda/waitlist-drawer.tsx:140-211`                               | sim      |
| D-E30 | Lista de espera: formulário adicionar (abrir/fechar, salvar, erro)                                                            | `waitlist-drawer.tsx:79-139`                                       | sim      |
| D-E31 | Lista de espera: marcar oferta/agendar/cancelar espera/voltar/remover                                                         | `waitlist-drawer.tsx:161-209`                                      | sim      |
| D-E32 | Agenda/dashboard sem permissão de escrita (viewer: sem Novo, sem ações, waitlist só leitura)                                  | `index.tsx:57,153-169`, `waitlist-drawer.tsx:79,161`               | sim      |
| D-E33 | Mês: dia fora do mês, botão + por dia, chips truncados                                                                        | `calendar-day.tsx:114-140`                                         | sim      |
| D-E34 | Dia/Semana: clique em horário vazio cria, chip abre popover, bloqueios sombreados                                             | `calendar-day.tsx:142-207`                                         | sim      |

(Sub-estados dentro de cada linha — 5 status × ações, 4 visões, 4 status da
waitlist, estados de cada formulário — foram auditados junto.)

## 2. Achados

### Shell, autenticação e cofre — achados

Formato: ID · tela/estado · regra · severidade · esforço (P/M/G), evidência,
por que viola, correção concreta.

### Alta

**A-01 · Login (clínico e nativo), erro ao carregar perfis/setup · #10 · alta · P**
Evidência: `login-page.tsx:37-42` queries sem branch de erro; `:110` só
`profilesQuery.isPending` vira loading; `:212-214` fallback é
`LoadingNotice "Carregando perfis locais..."`. Idem `native-vault/layout.tsx:436,570`.
Por quê: se `getSetupStatus`/`listAuthProfiles` falham, `data` fica `undefined`,
o login cai em "select" com zero perfis e mostra **carregando para sempre** —
erro, vazio e carregando indistinguíveis, sem retry; o médico fica preso na
tela de entrada achando que ainda está carregando.
Correção: branch `isError` explícito nos dois logins com mensagem
"Não foi possível carregar os perfis." + botão "Tentar novamente" (refetch);
vazio real (0 perfis sem erro) com texto próprio.

**A-02 · Gate, erro de sessão · #10/#4 · alta · P**
Evidência: `vault-access-gate.tsx:116-123` query de sessão; `:200-206` `ready`
exige `session.isSuccess`; `:283-291` qualquer não-ready vira
"Verificando acesso / Conferindo sessão e permissões...". O listener de falhas
(`:163-198`) só trata 0/401/423.
Por quê: erro 500/timeout da sessão = tela de "verificando" eterna, sem erro,
sem retry, inclusive nas rotas públicas (o gate envolve `/login` também,
`app-shell.tsx:758-766`). Mesmo padrão em `app-shell.tsx:77-112`: sem branch
`isError`, erro vira redirect para `/login` (como se tivesse deslogado) ou
spinner eterno em rota pública.
Correção: estado de erro do gate/sessão com causa em linguagem simples +
"Reconectar"; não redirecionar para login por erro de rede/servidor.

**A-03 · Onboarding do cofre, senha do perfil = senha mestra sem avisar · #4/#2 · alta · P**
Evidência: `access-form.tsx:253-264` cria o perfil com
`password: masterPassword.slice(0,128)`; o formulário (`:339-365`) só pede
"Senha mestra" e nunca diz que ela vira também a senha de login do perfil.
Por quê: decisão consequente escondida no código. Depois, na tela de login, o
usuário é cobrado por uma "Senha do perfil" que ele nunca definiu como tal —
e se a mestra tiver >128 caracteres, a senha do perfil é uma versão truncada
que ele desconhece. Copy que omite o que acontece viola #4 no ponto mais
sensível do produto.
Correção: uma frase junto ao campo: "Esta também será a senha do seu perfil
para entrar no prontuário." (e alinhar o limite de 128 ou removê-lo da cópia).

**A-04 · Cofre, becos sem ação: metadados ausentes e ambiente managed · #4/#9 · alta · P**
Evidência: `access-form.tsx:515-527` "Restaure uma cópia válida ou inicialize
um novo cofre local." — sem nenhum botão/link; `:207-215` managed:
"Aguarde a recuperação do ambiente ou contate o suporte." — sem retry nem
contato.
Por quê: a tela manda fazer algo que ela não oferece; apps reais de cofre
(1Password/Bitwarden) sempre dão a próxima ação (restaurar backup, tentar de
novo, onde fica o suporte). Em emergência clínica, beco = prontuário inacessível
sem caminho.
Correção: botões reais para as ações citadas (restaurar/inicializar conforme
permissão) e "Tentar novamente" no managed; se a ação é externa, dizer onde.

**A-05 · Dois logins e dois setups divergentes (clínico × nativo) · #5/#9 · alta · G**
Evidência: `auth/login-page.tsx` (319 linhas) × `native-vault/layout.tsx:381-578`;
`auth/setup-page.tsx` × `layout.tsx:289-379`. O nativo não tem aviso de PIN
removido/tentativas restantes (`login-page.tsx:216,246`), não tem
"Esqueci minha senha", seleciona perfil com botões primário/secundário
(`layout.tsx:481-495`, o selecionado vira CTA primário competindo com
"Entrar"), e o setup nativo não pede confirmação de senha, não valida PIN com
mensagem e **limpa todos os campos também no erro** (`layout.tsx:312-318`
`onSettled`), obrigando redigitar nome/CRM/especialidade.
Por quê: mesmo fluxo, duas implementações, comportamentos de segurança
diferentes conforme a rota (`/` × `/vault`) — o usuário aprende um e o outro o
surpreende; manutenção em dobro (#5 aplicado a telas inteiras).
Correção: um componente de login/setup parametrizado por API; apagar o
duplicado. Até lá, no mínimo portar pinLocked/tentativas/recuperação e não
limpar campos no erro.

**A-06 · Shell clínico, bloquear sessão/trancar cofre sem feedback de erro · #4/#10 · alta · P**
Evidência: mutações em `app-shell.tsx:179-234`; nenhum render de
`lockCurrentSession`/`lockVaultMutation.error` no arquivo; itens de menu só
`disabled` (`:596-606`). O módulo nativo tem banner de erro
(`layout.tsx:277-284`), o clínico não.
Por quê: clicar "Trancar cofre" e falhar = nada acontece visivelmente; o
usuário pode sair da sala achando que trancou. Em cofre clínico, falha
silenciosa de lock é risco, não detalhe visual.
Correção: erro visível (toast/banner) "Não foi possível trancar o cofre.
Tente novamente." e rótulo pending também no item de menu.

### Média

**A-07 · Entrada no app: 3–4 telas de loading em sequência · #10/#7 · média · M**
Evidência: gate "Verificando cofre" (`vault-access-gate.tsx:251`) → gate
"Verificando acesso" (`:283`) → "Carregando sessão..." (`app-shell.tsx:79`) →
`PageSkeleton` da rota (`router.tsx:458`), cada um com indicador e título
diferentes (`ArcRings work/load`, `DotCircle load`, skeleton pulsante).
`primitives.tsx:234-306` define 16 tipos de `ActivityIcon`.
Por quê: #10 pede um estado visual só; aqui o usuário atravessa quatro
"carregando" com nomes internos diferentes para uma espera só, e cada troca
recentra o conteúdo (shift).
Correção: um único estado de abertura (mesmo título/indicador do gate até a
rota) ou skeleton do shell; aposentar a maioria dos `kind` de loading.

**A-08 · `PageSkeleton` genérico de 2 painéis para toda rota · #10/#7 · média · M**
Evidência: `page-skeleton.tsx:4-27` (título + 2 botões + 2 painéis) usado em
todas as rotas lazy (`router.tsx:458`) e nas MedCalc (`:259,269,280`) —
agenda (lista/calendário), prontuário, configurações e impressão têm formatos
bem diferentes; já existe `ListSkeleton` (`:29`) para listas.
Por quê: skeleton que não imita o conteúdo causa o salto que #7/#10 querem
evitar, e vira enfeite reconhecível.
Correção: skeleton por formato (lista, detalhe, formulário) reusando
`ListSkeleton` onde a rota é lista; MedCalc com formato próprio.

**A-09 · Login, botão Google aparece tarde e empurra o formulário · #7/#10 · média · P**
Evidência: `google-sign-in.tsx:104-108,177` retorna `null` até a query de
ambiente resolver; `login-page.tsx:108` renderiza `<GoogleSignIn/>` acima do
formulário, sem espaço reservado nem divisor.
Por quê: quando a capability chega, um botão de altura cheia entra no topo e
empurra PIN/senha para baixo — shift exatamente onde o usuário vai clicar/
digitar; sem divisor, Google e login local parecem um bloco só.
Correção: reservar a altura (ou só renderizar o frame após resolver) e
separar com divisor "ou entre com seu perfil".

**A-10 · Popover de status: badge para o estado normal e tudo dito 3× · #6/#2 · média · P**
Evidência: `header-status-bar.tsx:141-153` título "Conexão em tempo real" +
subtítulo "Sincronização ativa..." + `Badge` verde "Conectado"; `:161` badge
colorido da origem; `:167-172` "Cofre criptografado / Desbloqueado" em verde;
`:226-262,292-295` microfone com badge + descrição que repete o badge
(ex.: ocioso: badge "Nenhum celular conectado como microfone" + descrição
"Nenhum celular conectado e nenhuma consulta aberta...").
Por quê: conectado/desbloqueado é o normal — badge verde permanente é o caso
clássico do #6; e cada fato aparece em título, subtítulo e selo (#2).
Exceção respeitada: gravando/offline merecem destaque.
Correção: estado normal em texto comum, sem badge; badge só para
offline/reconectando/gravando; cortar subtítulos que repetem o selo.

**A-11 · Shell, mesma ação em 3 lugares · #5 · média · P**
Evidência: bloquear sessão no header (`header-status-bar.tsx:522`), no menu do
usuário (`app-shell.tsx:596`) e Ctrl+L; ajuda no header (`:503`), no menu
(`app-shell.tsx:591`) e na palette; configurações na sidebar
(`command-palette.tsx:70`) e no menu (`app-shell.tsx:577`); modo performance
no menu (`:586`) e na palette (`command-palette.tsx:213`); ponto de conexão
na sidebar (`app-shell.tsx:330`, só expandida) e no header
(`header-status-bar.tsx:421`); "Conectar celular (QR)" duas vezes no mesmo
popover (`header-status-bar.tsx:195,337`).
Por quê: #5 — caminhos duplicados cobram atenção e divergem (o ponto da
sidebar some quando recolhida; o do header fica). Lock proeminente tem
justificativa de segurança: manter header + atalho, sair do menu.
Correção: um caminho visível por ação (+ atalho quando existir); QR uma vez
no popover; apagar o ponto da sidebar.
Nota: auto-bloqueio por inatividade (`app-shell.tsx:257-278`) não tem aviso
prévio nem contagem — só tooltip/popover informam os minutos. Apps reais
avisam antes de trancar; avaliar aviso de 1 min (segurança decide).

**A-12 · Palette promete "guias e dicas", abre "Ajuda rápida"; ajuda é parede de texto · #4/#2 · média · P**
Evidência: `command-palette.tsx:219-224` label "Reexibir guias e dicas" com
`run: onHelp`; destino `app-shell.tsx:648-725`: título "Ajuda rápida",
subtítulo que repete ("Atalhos, macros e fluxo do atendimento."), 4 caixas,
20 itens.
Por quê: o botão não diz o que acontece (#4) — não há guias/dicas para
reexibir; e a ajuda despeja tudo de uma vez, sem busca nem contexto da tela.
Correção: renomear para "Ajuda e atalhos" (ou implementar guias de verdade);
cortar subtítulo e itens que duplicam tooltips já existentes.

**A-13 · Palette, buscando duplicado, vazio prematuro e erro sem retry · #10/#7 · média · P**
Evidência: `command-palette.tsx:250-260` spinner no input e `:340-351` outro
spinner + "Buscando pacientes…" abaixo da lista; `:163` pacientes só com
≥2 caracteres, mas `:354-356` mostra "Nenhum resultado encontrado." mesmo
quando paciente nem foi buscado; `:352-353` erro é só texto.
Por quê: dois indicadores para uma espera (#10), bloco que entra/sai abaixo
da lista mudando a altura do diálogo (#7) e "nenhum resultado" falso para
termo curto.
Correção: um indicador só; com <2 caracteres, texto "Digite ao menos 2 letras
para buscar pacientes."; erro com "Tentar novamente".

**A-14 · Palette, hover e seleção por teclado divergem · #8/#9 · média · P**
Evidência: `command-palette.tsx:319-333` linhas sem `onMouseEnter` para
sincronizar `selection`; Enter executa `activeCommand` (`:286-288`), não a
linha sob o mouse; destaque é só cor (`bg-clinical-primary/10`).
Por quê: em palettes reais (Linear, VS Code, Raycast) hover = seleção; aqui o
usuário aponta uma linha, aperta Enter e abre outra — risco de clique/erro
em lista com pacientes.
Correção: `onMouseEnter` define a seleção; manter linha inteira clicável
(já é) e altura mínima confortável.

**A-15 · Dois frames de autenticação para o mesmo fluxo · #5/#9 · média · M**
Evidência: `auth/auth-frame.tsx:15-46` (max-w-md, ícone em caixa, subtítulo
"Pluma Health · Prontuário local criptografado") ×
`access-form.tsx:78-114` `Gate` (max-w-lg, sem ícone, sem subtítulo); ambos
repetem marca + "Cofre Local" no topo. O usuário atravessa Gate (cofre) →
AuthFrame (login) na mesma entrada.
Por quê: a tela muda de largura e de cabeçalho no meio do fluxo; marca dita
3× por tela (topo, subtítulo, título) é texto extra (#2) e duplicação de
componente (#5).
Correção: um frame só para cofre+auth, mesma largura; subtítulo só quando
acrescenta informação da etapa.

**A-16 · Cofre, jargão de implementação na cara do clínico · #4/#2 · média · P**
Evidência: `access-form.tsx:295` "criptografados localmente com AES-256-GCM e
Argon2id antes de qualquer gravação em disco"; `:137` "Chave de Recuperação
(256 bits)"; `:519-523` "vault.meta.json", "(fail-closed)".
Por quê: nome de algoritmo/arquivo não muda nenhuma decisão do médico (#2) e
não é copy simples (#4). A consequência ("sem a chave e sem a senha, não
recupera") fica — é exceção de segurança; o jargão sai.
Correção: "Seus prontuários ficam criptografados neste computador."; tirar
"(256 bits)"; metadados → "arquivo de controle do cofre".

**A-17 · Onboarding do cofre: tudo numa tela, auto-desbloqueio pré-marcado · #5 · média · M**
Evidência: `access-form.tsx:305-426` três caixas numeradas numa página só
(perfil, senha mestra, acesso rápido com checkbox do SO, PIN opcional e
bloqueio por inatividade); `:241` `enableOsUnlock` nasce marcado quando
disponível; `:385-392` explicado em texto pequeno dentro do bloco "acesso
rápido".
Por quê: a primeira tela do produto pede 8 decisões, incluindo uma de
segurança (abrir o cofre sozinho) pré-aceita e misturada a conveniências.
Apps reais separam o essencial (criar cofre + guardar chave) do opcional.
Correção: onboarding mínimo (perfil + senha + chave); PIN/inatividade/SO
depois, em Configurações ou etapa opcional claramente separada; checkbox de
auto-desbloqueio desmarcado ou com consequência em destaque.

**A-18 · Erros crus do servidor exibidos ao usuário · #4 · média · M**
Evidência: `access-form.tsx:430,589,644` `{error.message}`;
`layout.tsx:372,469,522,555,282`; `connect-qr-card.tsx:295`;
`auth/auth-error.ts:19` fallback devolve a mensagem crua.
Por quê: mensagem interna (possivelmente em inglês/técnica) não diz o que
fazer; #4 pede fato + ação. O mapeamento parcial de `auth-error.ts` mostra
que a intenção existe, mas o fallback a anula.
Correção: mapear códigos para mensagens pt-BR com próxima ação; cru só em
log/detalhe expansível para suporte.

**A-19 · MedCalc e impressão sem lock/status/ajuda · #9/#5 · média · P**
Evidência: `app-shell.tsx:783-842` `MedCalcLayout`/`PrintLayout` só têm
"Voltar ao prontuário" (+ busca no MedCalc); Ctrl+L só existe no `Shell`
clínico (`:240-255`), então no MedCalc o atalho cai no navegador.
Por quê: estado reverso some conforme a rota — quem está numa calculadora
não tranca a sessão pela UI nem pelo atalho aprendido; convenção quebrada
dentro do mesmo app (#9).
Correção: mesmo header mínimo nas três variantes (status + bloquear), ou ao
menos Ctrl+L global pós-login.

**A-20 · Header, rótulo de status muda de largura e empurra os botões · #7 · média · P**
Evidência: `header-status-bar.tsx:376-425` texto do gatilho varia
("Dispositivos" → "Reconectando" → "Gravando" → "Preparando microfone") sem
largura reservada, à esquerda de ajuda/bloquear; ponto da sidebar some ao
recolher (`app-shell.tsx:327-332`).
Por quê: ajuda e "Bloquear" se movem quando a conexão oscila — shift no
botão de segurança, justo durante instabilidade.
Correção: largura fixa/tabular para o rótulo ou só ponto+ícone com texto no
popover; manter um indicador só (ver A-11).

**A-21 · Pareamento, dois caminhos ao mesmo tempo e botão morto sem explicação · #5/#4 · média · P**
Evidência: `pairing-page.tsx:156-206` sem bundle mostra colar link + token +
nome do dispositivo juntos; submit desabilitado até token ≥24 caracteres
(`:201`) sem dizer o mínimo; `:207-209` texto final repete o fluxo.
Por quê: quem cola o link não sabe se ainda precisa do token (o link já o
contém); botão desabilitado sem motivo é adivinhação (#4).
Correção: fluxo em etapas ou abas ("Tenho o link do QR" / "Tenho o token");
hint do formato esperado sob o token; cortar o texto final.

**A-22 · Badges de rota coloridos por provedor em três telas · #6/#1 · média · P**
Evidência: `pairing-page.tsx:100-112` cada rota salva vira badge
verde/azul/cinza com URL inteira; `connect-qr-card.tsx:19-27,139-146` idem
(4 tons); `header-status-bar.tsx:44-50,161` badge da origem.
Por quê: cor por provedor não muda a ação (o texto já diz Tailscale/LAN) e
URL dentro de pílula colorida vira arco-íris de metadado (#1/#6). Exceção:
"somente este computador" (loopback) é o caso que merece destaque — hoje é
só mais um tom entre quatro.
Correção: rotas em texto mono comum, uma por linha; destaque só para
loopback/sem rota utilizável.

**A-23 · Modal QR, token expirado continua exibido como válido · #4/#10 · média · P**
Evidência: `connect-qr-card.tsx:81-87` token com TTL de 10 min; `:220-224`
mostra "válido até HH:MM", mas nada muda quando expira — QR, link e copiar
seguem ativos (`:228-286`).
Por quê: o celular escaneia um QR morto e o erro aparece do outro lado, longe
da causa; estado expirado não implementado.
Correção: ao expirar, esmaecer QR/link, texto "QR expirado" e foco no botão
"Gerar novo QR Code de conexão".

**A-24 · Gate offline, botão "Reconectar" que não pode funcionar offline · #4 · média · P**
Evidência: `vault-access-gate.tsx:232-249` mesma tela/copy para offline,
frozen, erro de ambiente e erro de status; botão sempre habilitado mesmo com
`!online`, quando o render continua preso no gate. Idem
`layout.tsx:182-198`.
Por quê: causas diferentes pedem ações diferentes (voltar a rede × servidor
caiu × configuração); botão que não muda nada ensina a desconfiar da UI.
Correção: copy por causa; offline → "Aguardando conexão…" desabilitado até
voltar a rede (o listener já existe, `:27-34`).

### Baixa

**A-25 · Cor decorativa: avatar por hash e ponto de conexão só-cor · #1 · baixa · P**
Evidência: `packages/ui/src/primitives/avatar.tsx:1-6,26` 4 tons escolhidos
por hash do nome (sidebar, login, palette); `app-shell.tsx:435-442` ponto
verde/âmbar `aria-hidden`, sem rótulo/tooltip.
Por quê: cor que não significa nada faz o usuário procurar significado (#1);
o ponto, além disso, duplica o status do header (A-11).
Correção: avatar neutro único; apagar o ponto da sidebar.

**A-26 · Setup, regras escondidas e sem caminho de volta · #2/#4 · baixa · P**
Evidência: `setup-page.tsx:71-101` senha com `minLength=8` mas rótulo sem o
mínimo (no cofre o rótulo diz "mínimo 12", `access-form.tsx:343`); placeholder
de PIN "Ex.: 2468" (`setup-page.tsx:97`, `access-form.tsx:402`) sugere um PIN
fraco e sequencial; erro "já configurado" manda voltar à seleção de perfis
sem link (`auth-error.ts:11`, `setup-page.tsx:107-114`).
Correção: mínimo no rótulo como no cofre; placeholder sem exemplo numérico
("4 a 6 dígitos" já está no rótulo); link "Voltar para entrar" no setup.

**A-27 · Pending inconsistente nos botões de entrada/confirmação · #10 · baixa · P**
Evidência: login mantém "Entrar"/"Desbloquear sessão" só desabilitados
(`login-page.tsx:148-153,256-285`), enquanto setup/pareamento trocam o texto
(`setup-page.tsx:119`, `pairing-page.tsx:205`); `confirm-dialog.tsx:41-58`
pending desabilita só confirmar — cancelar/Esc/backdrop seguem ativos e o
rótulo não muda.
Por quê: #10 exceção pede indicador no próprio botão; cancelar durante a
ação confirma uma saída que pode não ter acontecido.
Correção: "Entrando…" no login; no ConfirmDialog, pending trava fechar e
mostra estado no botão.

**A-28 · ConfirmDialog, padrão "Confirmar" e foco no confirmar · #4 · baixa · P**
Evidência: `confirm-dialog.tsx:26` `confirmLabel = "Confirmar"`; `:53` foco
inicial no confirmar quando `tone="primary"`. Os usos atuais passam rótulo
verbo+objeto e perigo foca cancelar (`:45`) — conformidade parcial.
Por quê: o padrão convida o próximo uso a nascer genérico (#4) e Enter
reflexo confirma.
Correção: tornar `confirmLabel` obrigatório; foco inicial sempre no cancelar
ou no título.

**A-29 · Alvos de clique abaixo de ~40px em largura de tablet · #8 · baixa · M**
Evidência: nav `md:min-h-8` (`app-shell.tsx:538`), pílulas do header
`md:min-h-7` (`header-status-bar.tsx:23`), `Button sm md:min-h-7` e ícone
`md:size-8` (`primitives.tsx:42-44`), itens de menu `md:min-h-9`
(`packages/ui/.../dropdown-menu.tsx:18`), linhas da palette `md:min-h-9`
(`command-palette.tsx:326`).
Por quê: `md` (≥768px) inclui tablet usado entre atendimentos; #8 pede alvo
confortável. No celular os mínimos são maiores (36–44px) — o problema é a
faixa intermediária.
Correção: piso de 40px até `lg`, densidade de desktop só acima disso.

**A-30 · Título repete o nome já visível; saudação com o primeiro perfil · #2/#4 · baixa · P**
Evidência: `login-page.tsx:100-106` título vira o nome do perfil, repetido no
cartão/linha selecionada (`:183-211`); `access-form.tsx:539-550` título
"Olá, {primeiro perfil}" mesmo com vários perfis, subtítulo contando perfis.
Por quê: nome dito duas vezes (#2) e saudação pode ser para a pessoa errada
num cofre compartilhado; título da tela deveria dizer a tarefa
("Desbloquear cofre"/"Entrar").
Correção: título fixo da tarefa; nome só no cartão/seleção.

**A-31 · Plumbing morto e espaço vazio para viewer · #5 · baixa · P**
Evidência: `app-shell.tsx:138,156,386` contexto `AppShellSlots` sem nenhum
provider no app e `headerSlots` nunca passado (só o separador do header
renderiza, `header-status-bar.tsx:498-502`); `app-shell.tsx:475-510` viewer
sem itens de "Novo" ainda renderiza o contêiner com `py-2` vazio.
Por quê: código morto que finge sistema (#5) e respiro fantasma na sidebar
de quem tem menos permissão.
Correção: remover slot/contexto ou usá-lo; não renderizar o contêiner vazio.

**A-32 · Vocabulário inconsistente para a mesma ação · #4 · baixa · P**
Evidência: "Bloquear sessão" (`app-shell.tsx:597`) × "Trancar cofre" (`:604`)
× "Desbloquear sessão" (`login-page.tsx:257`) × "Abrir cofre"
(`access-form.tsx:593`) × "Entrar" (`login-page.tsx:152`); nav "Início"
(`command-palette.tsx:40`) exibida como "Painel" na sidebar
(`app-shell.tsx:542`) e "Voltar ao painel" no NotFound (`router.tsx:417`).
Por quê: sinônimos para lock/unlock obrigam traduzir mentalmente o que cada
um fecha — justamente a distinção sessão × cofre que precisa ser cristalina.
Correção: glossário único: sessão = "Bloquear sessão"/"Entrar"; cofre =
"Trancar cofre"/"Destrancar cofre"; nome único para a home.

**A-33 · NotFound duplicado e copy vaga · #5/#4 · baixa · P**
Evidência: `router.tsx:404-429` e `:431-456` dois componentes quase iguais;
"O endereço acessado não corresponde a nenhuma tela ativa deste prontuário.";
botões `min-h-11` × `min-h-10` lado a lado.
Correção: um componente com destino parametrizado; copy direta
"Esta página não existe."; alturas iguais.

**A-34 · Animação de entrada em toda navegação/diálogo · #5/#7 · baixa · P**
Evidência: `styles.css:151-153,247-257` rota entra com fade+translateY(6px)
a cada troca; diálogos/popovers/toasts/drawer idem (`:70-164`). Respeita
`prefers-reduced-motion` e modo performance — conformidade parcial.
Por quê: movimento repetido em ferramenta de trabalho vira ruído e atrasa a
leitura do primeiro paint; não é shift de layout, é custo de atenção.
Correção: manter só onde comunica origem (drawer/popover); rota sem animação.

### Dashboard e Agenda — achados

**A-35 · Novo agendamento, cadastro de paciente abre drawer sobre drawer · #3 · alta · M**
Evidência: `agenda/new-appointment.tsx:188` formulário dentro de
`ScheduleDialog` (dialog modal, `agenda/schedule-controls.tsx:14-48`); o
`PatientPicker` dentro dele abre `RegistrationDrawer` via `createPortal`
(`schedule-controls.tsx:175-190`) quando a busca não encontra o paciente.
Por quê: é o único modal-aninhado claro da área — dois drawers empilhados,
Esc/foco/retorno ambíguos, exatamente o padrão do #3. (No dashboard o mesmo
picker é inline na página, sem problema; na waitlist `canRegister` é falso.)
Correção: cadastro como etapa/estado do mesmo drawer (substituir conteúdo e
voltar com paciente selecionado) ou formulário inline de cadastro rápido
(nome + nascimento) dentro do picker.

**A-36 · Badge de status em toda linha da agenda/dashboard · #6 · alta · P**
Evidência: `agenda/appointment-actions.tsx:25-34,172` toda linha ganha badge
(Agendado cinza, Em atendimento azul, Concluído verde, Cancelado/Faltou
vermelho); no dashboard somam-se "Atrasado" e "Próximo"
(`dashboard/today-queue.tsx:112-113`) — até 3 selos por linha.
Por quê: "Agendado" e "Concluído" são o normal e ganham selo colorido; o
atrasado, que é a exceção, compete com os demais (#6). O guia cita
explicitamente: consulta confirmada sem selo; falta/atraso marcam.
Correção: status normal em texto comum ou nada; selo só para
Atrasado/Faltou/Cancelado (e talvez Em atendimento, um só); "Próximo" já tem
destaque de fundo na linha (`today-queue.tsx:85-87`), o badge é redundante.

**A-37 · Linha da agenda/dashboard não é clicável, só o nome · #8 · média · M**
Evidência: `agenda/agenda-list.tsx:104-156` e `today-queue.tsx:82-134`:
`<article>` sem clique/hover; único alvo de navegação é o link do nome
(`agenda-list.tsx:124-130`). O resto da linha é área morta entre botões.
Por quê: #8 pede linha inteira como alvo para abrir o prontuário; hoje o
alvo é um texto sublinhado, longe dos botões de ação.
Correção: linha inteira clicável para o prontuário (com ações secundárias
delimitadas e `stopPropagation`), hover de ponta a ponta, Enter no teclado.

**A-38 · Chips do calendário coloridos por status, sem texto de status · #1/#6 · média · P**
Evidência: `agenda/calendar-day.tsx:31-37` cinco cores de fundo/borda por
status aplicadas a todo chip; o texto do chip é só hora + nome (`:72-74`),
o status só existe no `aria-label` e na cor.
Por quê: cor é o único canal do status e está em 100% dos itens — quem não
decorou o código de cores (ou não distingue as cores) não lê a agenda;
concluído verde e agendado azul são o normal pintado (#1/#6). Calendários
reais (Google) usam cor por calendário/categoria com legenda, não por
status sem legenda.
Correção: chip neutro para agendado/concluído; cor só para
faltou/cancelado/atrasado; ou manter cor e acrescentar o status em texto no
chip/popover com legenda.

**A-39 · Loading com formato errado: skeleton de lista no calendário, bloco único no dashboard · #10/#7 · média · M**
Evidência: `agenda/index.tsx:187-190` qualquer visão (Dia/Semana/Mês
incluídas) carrega com `ListSkeleton` de 5 linhas e depois vira grade;
`dashboard-page.tsx:80-84` um bloco `h-40` vira fila + formulário em duas
colunas. Waitlist/slots/busca usam `LoadingNotice` de texto
(`waitlist-drawer.tsx:146`, `new-appointment.tsx:318`,
`schedule-controls.tsx:138`).
Por quê: skeleton que não imita o conteúdo causa o salto do #7 e cada tela
tem seu indicador (#10).
Correção: skeleton de grade para Dia/Semana/Mês, skeleton fila+formulário no
dashboard, e um padrão só para listas dentro de drawer.

**A-40 · Banner de onboarding e blocos Google entram empurrando o conteúdo · #7 · média · P**
Evidência: `dashboard/local-resource-onboarding.tsx:21-33` retorna `null`
até a query resolver e então insere o banner acima da fila
(`dashboard-page.tsx:77-79`); `agenda-list.tsx:73-84` lista de blocos Google
insere acima dos compromissos quando `blocks` resolve (query separada,
`index.tsx:101-104`).
Por quê: conteúdo tardio acima da tarefa principal desloca a fila que o
médico já está lendo/clicando.
Correção: reservar espaço, renderizar abaixo da fila, ou só mostrar após o
primeiro paint completo sem empurrar (ex.: banner fixo inferior dispensável).

**A-41 · Dashboard com formulário permanente e dois CTAs primários · #5 · média · M**
Evidência: `dashboard-page.tsx:68-74` botão primário "Buscar paciente" e
`:102-104` painel "Novo horário" sempre aberto ao lado da fila, com seu
próprio submit primário "Agendar" (`appointment-form.tsx:101-104`).
Por quê: a tarefa do painel é o dia de hoje; um formulário de 6 campos
permanente compete com a fila e duplica o fluxo "Novo agendamento" da agenda
(que ainda tem serviço/local/modalidade que o do dashboard não tem — dois
formulários divergentes para a mesma ação).
Correção: botão "Novo agendamento" abrindo o mesmo drawer da agenda; apagar
o formulário embutido e o formulário duplicado.

**A-42 · Filtros de status com contagem na fila de hoje · #5 · média · P**
Evidência: `today-queue.tsx:8-14,52-72` cinco chips (Todos/Aguardando/Em
atendimento/Concluídos/Cancelados ou faltas) cada um com contador, para uma
lista de um dia só.
Por quê: é o cartão-de-estatística do #5 em forma de chip; a fila do dia se
lê inteira, e concluídos/cancelados já estão visualmente no fim. Nenhuma
decisão depende do contador.
Correção: remover filtros/contadores; no máximo recolher concluídos/
cancelados num grupo expansível no fim da lista.

**A-43 · Agenda: barra de filtros e três ações sempre visíveis · #5 · média · P**
Evidência: `agenda/agenda-filters.tsx:36-131` caixa de filtros permanente
(visão + Profissionais + Status) mesmo com um profissional só;
`index.tsx:152-170` cabeçalho com "Lista de espera", "Configurações da
agenda" e "Novo agendamento".
Por quê: filtro de profissional com uma opção e link de configuração na tela
de trabalho são peso permanente para uso raro; sobra menos agenda na tela.
Correção: esconder Profissionais quando há ≤1; Configurações só no menu/
configurações; Status recolhido ou só na Lista.

**A-44 · Até 4 botões secundários iguais por linha · #5/#8 · média · M**
Evidência: `appointment-actions.tsx:171-249` linha agendada mostra badge +
Atender + Remarcar + Faltou + Cancelar, todos `variant="secondary"` do mesmo
tamanho.
Por quê: a ação principal (Atender) não se distingue das destrutivas/raras;
quatro alvos iguais por linha × 30 linhas é ruído e risco de clique errado
em "Faltou/Cancelar" ao lado de "Atender".
Correção: Atender primário; Remarcar/Faltou/Cancelar em menu `…` da linha.

**A-45 · Drawer de novo agendamento com 11 campos e 3 textos livres · #5 · média · M**
Evidência: `new-appointment.tsx:196-384` paciente, profissional, serviço,
modalidade, local, duração, horário, motivo, "Contexto do agendamento para a
equipe", notas — motivo/contexto/notas são três campos de texto livre
sobrepostos, todos visíveis de uma vez.
Por quê: agendar é tarefa de recepção rápida; serviço/modalidade/local/
contexto/notas são opcionais e empurram o essencial. Três textos livres sem
distinção clara geram preenchimento duplicado ou vazio.
Correção: essencial visível (paciente, profissional, horário, duração);
resto em "Mais opções" recolhido; fundir contexto/notas ou rotular a
diferença com exemplo.

**A-46 · Waitlist: badge em todo item e até 3 botões por item · #6/#5 · média · P**
Evidência: `waitlist-drawer.tsx:155-157` selo de status em todo item
(Aguardando é o normal); `:161-209` até Agendar + Cancelar espera + Voltar
à espera/Marcar oferta/Remover.
Por quê: mesmo padrão do A-36 em miniatura; ações raras (cancelar/remover)
com o mesmo peso de Agendar.
Correção: selo só para "Horário oferecido" (exceção que pede ação);
secundárias em menu.

**A-47 · Texto extra e contagem com "(s)" · #2/#4 · baixa · P**
Evidência: `dashboard-page.tsx:64-66` subtítulo "Atendimentos de hoje e o
próximo horário." sob "Painel do dia"; `today-queue.tsx:43` descrição
"Iniciar atendimento, concluir e retornar para a agenda.";
`agenda-list.tsx:65` "N agendamento(s) encontrado(s)." acima da lista que já
mostra os itens.
Correção: apagar os três; contagem, se ficar, com plural correto e só quando
há paginação.

**A-48 · "Sem motivo informado" e metadados empilhados em toda linha · #2/#5 · baixa · P**
Evidência: `agenda-list.tsx:135-153` e `today-queue.tsx:115-122`: linha sem
motivo exibe "Sem motivo informado"; notas, contexto da equipe e motivo do
status empilham como três linhas de texto miúdo.
Por quê: ausência de dado não precisa de frase em toda linha; metadado
operacional compete com nome/horário.
Correção: omitir quando vazio; notas/contexto só no popover/detalhe.

**A-49 · Copy vaga em ações da agenda · #4 · baixa · P**
Evidência: "Confirmar" genérico no motivo de falta/cancelamento
(`appointment-actions.tsx:269-274`, o título do campo diz o motivo, o botão
não repete a ação); "Desfazer status" (`:247`); paginação "Anterior/Próxima"
sem objeto (`agenda-list.tsx:169,179`); "Novo horário" (dashboard) × "Novo
agendamento" (agenda) para a mesma ação; "Ver próximos"
(`agenda-filters.tsx:92-94`).
Correção: "Confirmar falta"/"Confirmar cancelamento", "Reagendar" ou
"Voltar para agendado", "Página anterior/próxima", um nome só para criar.

**A-50 · Sucesso sem confirmação visível ao agendar · #10 · baixa · P**
Evidência: `appointment-form.tsx:42-50` sucesso só limpa o formulário;
`new-appointment.tsx:143-150` sucesso só fecha o drawer. Nenhum toast/texto
de confirmação nos dois fluxos (o erro, em contraste, é inline).
Por quê: quem agendou não sabe se salvou sem procurar o item na lista —
estado de sucesso indistinguível de "fechei sem querer".
Correção: toast "Agendamento salvo para {paciente}, {data} {hora}" nos dois
fluxos (o provider de toast já existe no shell).

## 3. Conformidades (o que está bom — não "corrigir")

1. **Sem bordas esquerdas coloridas nem arco-íris de lista (#1):** nenhum
   `border-l` colorido no escopo; nav, palette e perfis são uniformes, cor
   reservada a estado (ativo, perigo, gravando).
2. **Sem modal aninhado (#3):** a palette fecha antes de abrir a Ajuda
   (`command-palette.tsx:243-246`), o popover fecha antes do modal QR
   (`data-popover-close`, `header-status-bar.tsx:195`), a ajuda a partir do
   drawer móvel fecha o drawer antes (`app-shell.tsx:308-311`) e Ctrl+K não
   abre sobre diálogo aberto (`command-palette.tsx:125`).
3. **Linha inteira clicável onde importa (#8):** perfil no login é o cartão
   inteiro (`login-page.tsx:160-195`), linhas da palette e da nav são o alvo
   todo, com foco visível.
4. **Confirmações com verbo e foco seguro (#4):** usos reais do ConfirmDialog
   passam rótulos como "Descartar rascunho"/"Revogar chave" e perigo foca o
   cancelar (`confirm-dialog.tsx:45`).
5. **Exceções de segurança bem marcadas (#6/#2):** gravando e offline têm
   destaque forte, PIN removido/tentativas restantes são explícitos, e o
   recibo da chave de recuperação mantém o texto de consequência irreversível
   com confirmação obrigatória (`access-form.tsx:180-194`) — nada disso deve
   ser "limpo" pela régua estética.
6. **Estados reversos existem:** bloquear/destrancar, sair/entrar, cancelar
   handoff do Google, voltar do modo recuperação para senha mestra — sem
   portas de mão única no fluxo principal (as exceções são A-04).

7. **Agenda sem estatística decorativa no topo (#5):** diferente do exemplo
   ruim do guia, não há fileira de cartões de contadores; a tela abre direto
   na lista/grade. Dashboard idem — o excesso dele é filtro/formulário
   (A-41/A-42), não estatística.
8. **Erro de agenda não finge vazio (#10):** "Não foi possível carregar a
   agenda. Nenhum horário foi apresentado como vazio." + retry
   (`dashboard-page.tsx:49`, `agenda-list.tsx:90`) — exatamente a distinção
   carregando/vazio/erro que o #10 pede.
9. **Conflito de agenda bem desenhado (#3/#4):** aviso inline no formulário,
   com motivo do encaixe e confirmação explícita, sem modal sobre modal
   (`schedule-review.tsx:48-115`); editor de remarcar/vincular também é
   inline (`appointment-editor.tsx:144-269`).
10. **Copy majoritariamente literal (#4):** "Novo agendamento", "Lista de
    espera", "Vincular paciente", "Salvar na lista de espera", "Ver horários
    sugeridos" — verbo + objeto, sem metáfora nem emoji na área inteira.

## 4. Não verificável só por código

- Layout shift real (CLS), tempos de loading e flashes: dependem de rede/CPU/
  Electron; A-07/A-09/A-20 são inferência de código, não medição.
- Contraste e legibilidade em dark mode, foco visível renderizado, tamanhos
  reais de toque em tablet/celular (A-29 é leitura de classes).
- Chrome desktop (overlay, área arrastável, selo Remoto) e impressão do recibo
  da chave (`window.print()`, `access-form.tsx:170` — sem CSS de impressão
  específico no escopo, mas o resultado só se confirma imprimindo).
- Handoff do Google no navegador do sistema, leitura real do QR e expiração
  em uso (A-23), comportamento do auto-bloqueio com o médico lendo sem tocar
  no mouse/teclado.
- Conteúdo dos toasts e das telas de destino (dashboard, agenda, prontuário):
  outras frentes; aqui só provider/primitiva e o shell que os envolve.
- Se os atalhos listados na Ajuda (Ctrl+S, Alt+N, Alt+P, macros) correspondem
  ao comportamento real das telas de destino — fora deste escopo.

- Dashboard/agenda: layout shift real dos banners/blocos (A-40) e dos
  skeletons (A-39), altura real das linhas com ações em tablet, truncamento
  dos chips do Mês com nomes longos, e se o formulário permanente do
  dashboard (A-41) é usado de fato pela recepção — isso é dado de uso, não
  de código.
