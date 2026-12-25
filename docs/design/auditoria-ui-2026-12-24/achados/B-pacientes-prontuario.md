# Auditoria B — Pacientes e prontuário (parte longitudinal)

Snapshot: `dev` commit `bad2f74` (24/12/2026), em `~/workspace/pluma-ui-auditoria/repo`.
Régua: `guia-ui-unslop.md` (regras #1–#10). Método: leitura do código-fonte real
(apps/web). Sem execução do app — estados que dependem de renderização real estão
declarados como não verificáveis no fim. Segurança clínica vence estética:
alergia/alerta visível não foi contado como excesso.

Escopo lido: `features/patients/*`, `components/patient-form.tsx`,
`patient-detail/index.tsx`, `patient-header.tsx`, `omni-dialog.tsx`,
`patient-overview.tsx` (+ `clinical-summary-panel`, `safety-panel`,
`vitals-panel`, `overview-ai-summary`), `timeline-panel.tsx`,
`patient-edit-panel.tsx`, `patient-extended-panel.tsx`, `pending/new-pending.tsx`
(modal aberto a partir do resumo) e primitivas (`Badge`, `ListSkeleton`, `Dialog`).
Fora do escopo (outras áreas): abas consulta/receitas/exames/atestados/revisões
em si, `labs-panel`/`overview-trends` em detalhe (só a moldura no resumo).

## 1. Estados enumerados e auditados

| #   | Rota / superfície                            | Estado                                                                                                                                                                                           | Auditado |
| --- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| 1   | `/patients`                                  | carregando inicial (ListSkeleton 6 linhas)                                                                                                                                                       | sim      |
| 2   | `/patients`                                  | lista com pacientes (tabela, avatar, contato, grupos)                                                                                                                                            | sim      |
| 3   | `/patients`                                  | lista vazia / busca sem resultado ("Nenhum paciente encontrado.")                                                                                                                                | sim      |
| 4   | `/patients`                                  | erro da query + "Tentar novamente"                                                                                                                                                               | sim      |
| 5   | `/patients`                                  | refetch com placeholderData (busca/filtro/página trocando)                                                                                                                                       | sim      |
| 6   | `/patients`                                  | paginação (Anterior/Próxima, contador)                                                                                                                                                           | sim      |
| 7   | `/patients`                                  | sem permissão de escrita (viewer: sem Novo, sem checkbox, sem menu de escrita)                                                                                                                   | sim      |
| 8   | `/patients`                                  | seleção múltipla ativa (barra de seleção)                                                                                                                                                        | sim      |
| 9   | `/patients` filtros                          | busca + ordenação (recentes/nome)                                                                                                                                                                | sim      |
| 10  | `/patients` filtros                          | pills de grupo (todos/grupo ativo) + Novo grupo/Editar grupo                                                                                                                                     | sim      |
| 11  | `/patients` filtros                          | pills de completude (sem nascimento/endereço/telefone/e-mail, com contagem, desabilitadas sem counts)                                                                                            | sim      |
| 12  | `/patients` filtros                          | erro ao carregar grupos                                                                                                                                                                          | sim      |
| 13  | `/patients` menu da linha                    | Abrir prontuário / Editar grupos / Enviar para lixeira                                                                                                                                           | sim      |
| 14  | Drawer Novo paciente (`?new=1` ou botão)     | formulário vazio/preenchido, idade calculada                                                                                                                                                     | sim      |
| 15  | Drawer Novo paciente                         | CPF inválido (erro inline)                                                                                                                                                                       | sim      |
| 16  | Drawer Novo paciente                         | aviso de duplicidade (CPF ou nome+nascimento) com Abrir/Vincular                                                                                                                                 | sim      |
| 17  | Drawer Novo paciente                         | erro ao verificar duplicidades + tentar novamente                                                                                                                                                | sim      |
| 18  | Drawer Novo paciente                         | verificando duplicidade (botão desabilitado sem indicador)                                                                                                                                       | sim      |
| 19  | Drawer Novo paciente                         | details "Dados cadastrais opcionais" (CNS/estado civil/CEP/não tenho CEP)                                                                                                                        | sim      |
| 20  | Drawer Novo paciente                         | details "Telefones adicionais" (0..n telefones, remover)                                                                                                                                         | sim      |
| 21  | Drawer Novo paciente                         | salvando / erro ao salvar / criado mas opcionais pendentes (retry)                                                                                                                               | sim      |
| 22  | Dialog Editar grupos (1 ou vários pacientes) | com grupos / sem nenhum grupo / parcial (indeterminate) / salvando / erro                                                                                                                        | sim      |
| 23  | Dialog Novo/Editar grupo                     | nome/cor/descrição, salvar, erro                                                                                                                                                                 | sim      |
| 24  | Dialog Editar grupo                          | confirmação "Remover grupo" sobre o dialog (confirm aninhado)                                                                                                                                    | sim      |
| 25  | Dialog Enviar para a lixeira                 | motivo obrigatório, erro, enviando                                                                                                                                                               | sim      |
| 26  | Banner pós-arquivar                          | sucesso + Desfazer / Ver lixeira / Dispensar; erro ao restaurar                                                                                                                                  | sim      |
| 27  | `/patients/$patientId`                       | carregando prontuário (skeleton de 3 barras)                                                                                                                                                     | sim      |
| 28  | `/patients/$patientId`                       | erro / paciente não encontrado (404) + retry                                                                                                                                                     | sim      |
| 29  | Header fixo                                  | nome, badge de idade, nascimento·CPF·telefone                                                                                                                                                    | sim      |
| 30  | Header                                       | chips de segurança prontos (alergias/alertas/problemas/medicamentos, vazios e preenchidos, >3 compacto/details)                                                                                  | sim      |
| 31  | Header                                       | segurança carregando / segurança em erro (bloqueio)                                                                                                                                              | sim      |
| 32  | Header                                       | notas do cadastro em destaque (warning)                                                                                                                                                          | sim      |
| 33  | Header                                       | CTAs com escrita (Atender/Retomar/Abrindo, Omni, Adicionar segurança) e sem escrita (só menu)                                                                                                    | sim      |
| 34  | Header menu •••                              | Agendar consulta / Agendar retorno / Exportar / Imprimir-PDF, por permissão                                                                                                                      | sim      |
| 35  | Dialog Confirmar retorno                     | data/hora/duração, revisão de conflito, erro, agendando; sucesso vira mensagem no header + toast                                                                                                 | sim      |
| 36  | Dialog Exportar prontuário                   | finalidade + checkbox + frase de confirmação, erro, exportando                                                                                                                                   | sim      |
| 37  | Dialog Adicionar segurança                   | tipo/nome/detalhes, salvando, erro                                                                                                                                                               | sim      |
| 38  | Dialog Omni (Ctrl+K/botão)                   | vazio/inválido, preview (sinais/segurança/retorno), confirmar, erro, criando                                                                                                                     | sim      |
| 39  | Dialog Omni                                  | comando `calcular` sem consulta / com escolhas / calculando / cancelado / erro / resultado parcial                                                                                               | sim      |
| 40  | Abas do prontuário (8)                       | navegação por teclado, grid 4 colunas no mobile                                                                                                                                                  | sim      |
| 41  | Aba resumo                                   | barra "Ir para" (desktop) / details "Ir para seção" (mobile)                                                                                                                                     | sim      |
| 42  | Resumo: painel Resumo clínico                | texto/compacto expansível, vazio, última atualização, erro/carregando da seção                                                                                                                   | sim      |
| 43  | Resumo: disclosure Editar resumo             | formulário 5 campos, busca CID (buscando/erro/resultados), salvar, conflito de sessão, somente leitura, revisões                                                                                 | sim      |
| 44  | Resumo: Síntese por IA                       | sem provedor, provedor em erro, aguardando registros, gerar, gerando/cancelar, erro, desatualizada, resultado com fontes, vazia                                                                  | sim      |
| 45  | Resumo: Próximos passos                      | agendamentos (vazio/lista/total), pendências (prioridade alta/sem prazo), plano do último atendimento, metas; cada um carregando/erro/vazio                                                      | sim      |
| 46  | Resumo: modal Nova pendência                 | título/motivo/área/prioridade/prazo, salvando, erro                                                                                                                                              | sim      |
| 47  | Resumo: Sinais vitais                        | últimos valores por parâmetro, vazio, disclosure evolução (gráficos), disclosure registrar+histórico, contexto não confirmado                                                                    | sim      |
| 48  | Resumo: Segurança clínica                    | 4 quadrantes (alergias/alertas sem limite; problemas/medicamentos limite 3), conciliação, disclosure gerenciar (adicionar/editar/resolver/reativar com motivo, conflito, somente leitura, vazio) | sim      |
| 49  | Resumo: Resultados laboratoriais             | últimos por analito, escores aceitos, disclosures evolução/gerenciar, vazio/erro/carregando                                                                                                      | sim      |
| 50  | Resumo: Últimos atendimentos                 | em andamento/concluído/teleconsulta, vazio, mostrar mais/menos                                                                                                                                   | sim      |
| 51  | Resumo: Documentos e arquivos                | 4 grupos com contagem (exames/receitas/atestados/arquivos), vazio por grupo, links de impressão/download                                                                                         | sim      |
| 52  | Resumo: Cadastro (prévia)                    | telefone/e-mail/endereço, grupos, como conheceu; carregando/erro/vazio por bloco                                                                                                                 | sim      |
| 53  | Aba linha do tempo                           | carregando (spinner+texto), erro parcial, lista de cards por tipo                                                                                                                                | sim      |
| 54  | Linha do tempo                               | filtros tipo+busca, limpar filtros, mostrar mais, vazio sem registros × vazio por filtro                                                                                                         | sim      |
| 55  | Aba cadastro: Cadastro                       | formulário, somente leitura, CPF inválido, dirty, salvando, erro, sucesso                                                                                                                        | sim      |
| 56  | Aba cadastro                                 | confirmação de descarte ao navegar com alterações (blocker)                                                                                                                                      | sim      |
| 57  | Aba cadastro: Perfil ampliado                | cards de contato, como conheceu, grupos; carregando/erro/vazio                                                                                                                                   | sim      |
| 58  | Cadastro: dialogs                            | Editar contato (telefone/e-mail/endereço), Editar como conheceu, Editar grupos                                                                                                                   | sim      |
| 59  | Cadastro: exportar resumo do caso            | confirmação de risco, exportando, erro, sucesso (toast)                                                                                                                                          | sim      |
| 60  | Cadastro: seções do perfil                   | histórico familiar, vacinas, acompanhantes, metas, consentimentos (vazio/preenchido/adicionar/remover), salvar perfil, descartar rascunho                                                        | sim      |

Total: **60 estados** enumerados e auditados pelo código.

## 2. Achados

Severidade: alta = atrapalha a tarefa principal ou dilui alerta clínico;
média = ruído recorrente; baixa = polimento.

### Lista de pacientes

**B-01 · alta · #8** — Linha da lista não é clicável inteira, mas o hover finge que é.
Estado 2. Evidência: `patients/patient-directory.tsx:96-98` hover na `<tr>` inteira;
o único link é a célula do nome (`:116-138`); contato, grupos e resto da linha são
mortos. Correção: linha inteira como alvo (link estendido/`onClick` com semântica),
checkbox e menu como áreas próprias. Esforço M.

**B-02 · média · #1+#6** — Grupos têm cor arbitrária e viram badge colorido em toda linha.
Estados 2, 10, 57. Evidência: `patients/patient-groups.tsx:9-19` tons sage/blue/rose/amber,
com rose = `bg-clinical-danger-surface` (cor de perigo para grupo comum);
`GroupBadge` em toda linha (`patient-directory.tsx:133-148`, duplicado no mobile
`:131-136`); campo "Cor" no editor (`patient-groups.tsx:165-172`). Grupo é categoria
administrativa, não exceção: o nome já diz; a cor rosa compete com alerta clínico.
Correção: badge neutro só com nome (ou texto puro); remover campo Cor. Esforço P.

**B-03 · média · #5** — Painel de filtros sempre aberto com três fileiras.
Estados 9–11. Evidência: `patients/patient-filters.tsx:41-141` — busca+ordenação,
pills de todos os grupos, pills de completude com contagem, sempre visíveis mesmo
para quem só quer abrir um paciente. Completude é tarefa de saneamento cadastral,
não da busca diária. Correção: busca + grupo visíveis; ordenação e completude atrás
de "Filtros" (details) ou só mostrar completude quando houver faltantes > 0.
Esforço M.

**B-04 · baixa · #5+#2** — Cabeçalho decorativo: ícone em caixa colorida + contagem.
Estado 2. Evidência: `patients/index.tsx:62-71` (`UsersRound` em `rounded-2xl
bg-clinical-accent-surface`, subtítulo "N pacientes" que repete o título e ainda
mostra "0 pacientes" durante o carregamento, pois `total` vem de `data?.total ?? 0`
em `use-patient-directory.ts:51`). Correção: título + botão; contagem só após
carregar, ou junto da paginação (onde já existe). Esforço P.

**B-05 · média · #3** — Confirmação de remover grupo abre modal sobre o modal de editar grupo.
Estado 24. Evidência: `patients/patient-groups.tsx:143-205` — `Dialog` do editor e
`{dialog}` do `useConfirmDialog` renderizados juntos; `confirm()` chamado de dentro
do form (`:188-194`). Correção: confirmação como estado do mesmo dialog
(substitui o conteúdo) ou remover direto com desfazer. Esforço P.

**B-06 · baixa · #5** — Campo "Descrição" do grupo é coletado e nunca exibido.
Estados 10, 23. Evidência: `patient-groups.tsx:173-179` grava `description`;
nenhuma tela da área lê `group.description` (busca no escopo só encontra o editor).
Correção: remover o campo ou exibir a descrição onde o grupo é escolhido. Esforço P.

**B-07 · baixa · #4+#9** — Dialogs sem botão Cancelar (só o X do cabeçalho).
Estados 22, 25, 58. Evidência: `patients/index.tsx:164-170` (arquivar: só
"Enviar para lixeira"), `patient-groups.tsx:97-99` (só "Salvar grupos"),
`patient-extended-panel.tsx:253-255` (só "Salvar"). Outros dialogs da mesma área
têm Cancelar explícito (retorno, exportar, segurança, Omni). Correção: padronizar
Cancelar + ação primária. Esforço P.

**B-08 · média · #10+#7** — Carregamento inconsistente na lista: skeleton bom, mas total zerado, contagens "–" e lista antiga sem sinal de refetch.
Estados 1, 5, 11. Evidência: skeleton correto em `patients/index.tsx:83-89`; mas
header mostra 0 (B-04), pills de completude mostram "–" desabilitadas
(`patient-filters.tsx:126-133`) e, ao trocar busca/filtro, `placeholderData`
mantém a lista anterior sem nenhum indicador de atualização
(`use-patient-directory.ts:47-49`) — resultado velho apresentado como atual.
Correção: manter skeleton só no primeiro load; em refetch, indicador discreto na
lista; esconder contagens até chegarem. Esforço P.

**B-09 · baixa · #4+#5** — Copy e duplicação na lista: "Anterior/Próxima" sem objeto e "Abrir prontuário" duplicado.
Estados 6, 13. Evidência: `patient-directory.tsx:180-197` ("Anterior"/"Próxima");
menu da linha repete a navegação do nome (`:157-159`). Correção: "Página anterior/
Próxima página" (ou só contador + setas com aria-label) e tirar "Abrir prontuário"
do menu, deixando só Editar grupos/Enviar para lixeira. Esforço P.

**B-10 · média · #5+#2** — Drawer de cadastro carrega opcionais demais e botão desabilitado sem explicação.
Estados 14–21. Evidência: `registration-drawer.tsx:168-275` dois details
(opcionais + telefones adicionais com código/tipo/nota por telefone) num cadastro
cuja tarefa é nome+nascimento+CPF; intro redundante "Preencha nome completo,
nascimento e CPF." (`components/patient-form.tsx:34`); "Idade calculada: N anos"
(`registration-drawer.tsx:123-125`) empurra o form ao digitar a data (#7); botão
desabilitado enquanto verifica duplicidade sem nenhum "Verificando…"
(`:92-100, 283-298`). Correção: opcionais/telefones só na aba cadastro; idade ao
lado do campo sem deslocar; texto de estado no botão durante a verificação.
Esforço M.

### Header do prontuário

**B-11 · alta · #6+#1** — Quatro chips de segurança sempre visíveis, coloridos, mesmo vazios; idade em badge azul.
Estados 29–30. Evidência: `patient-header.tsx:161` `<Badge tone="blue">{idade} anos</Badge>`;
`:297-315` chips Alergias (vermelho), Alertas (âmbar), Problemas (azul),
Medicamentos (verde) renderizados sempre, com texto "sem registro" quando vazios
(`:604`). Alergia vazia em vermelho treina o olho a ignorar vermelho; azul/verde
para problemas/medicamentos é cor sem significado de exceção. Correção: idade em
texto junto de nascimento; chip só quando há registro ativo (alergias/alertas
sempre que existirem — exceção clínica legítima), problemas/medicamentos em texto
neutro ou só no resumo; "sem registro" vira texto discreto único, não 4 selos.
Esforço M.

**B-12 · média · #4+#5** — CTAs do header com jargão e verbo sem objeto.
Estado 33. Evidência: `patient-header.tsx:188` "Atender"/"Retomar" (retomar o quê?),
`:201` "Omni" (nome interno, sem pista do que faz), `:212-213` "Adicionar
segurança" (segurança não é objeto). Correção: "Iniciar consulta"/"Retomar
consulta", "Comando rápido" (com Ctrl+K visível) ou mover Omni para o menu,
"Adicionar alergia/alerta". Esforço P.

**B-13 · média · #7** — Faixa de segurança/mensagens empurra o conteúdo e não acompanha a rolagem.
Estados 30–32, 35. Evidência: header sticky só em `lg` e só a primeira fileira
(`patient-header.tsx:147`); a fileira de chips/notas/mensagens (`:272-340`) não é
sticky — alergia some ao rolar no resumo longo e no mobile; mensagem de retorno
agendado e notas aparecem empurrando as abas (`:273-293`), sem dispensar. Correção:
incluir alergias/alertas na parte sticky (ou compactar), reservar altura da faixa
e dar "Dispensar" à mensagem de sucesso (o toast já confirma). Esforço M.

**B-14 · baixa · #2+#4** — Dialog Adicionar segurança com rótulos verbosos e "Salvar" genérico.
Estado 37. Evidência: `patient-header.tsx:682,699,707` "Tipo de segurança",
"Nome do item de segurança", "Detalhes do item de segurança"; botão "Salvar"
(`:724`). Correção: "Tipo", "Nome", "Detalhes" e "Adicionar alergia" conforme o
tipo. Esforço P. (Os dialogs de retorno/exportar estão bons: identidade do
paciente repetida e confirmação proporcional ao risco — ver conformidades.)

**B-15 · média · #3** — Ctrl+K abre o Omni por cima de outro modal já aberto.
Estados 35–39. Evidência: handler global em `patient-detail/index.tsx:407-415`
abre o Omni sem verificar se há dialog aberto; com "Adicionar segurança" ou
"Exportar" aberto, o Omni empilha um segundo modal. Correção: ignorar Ctrl+K
quando já houver dialog modal aberto (ou fechar o anterior). Esforço P.

### Aba resumo

**B-16 · alta · #5** — Resumo é um segundo prontuário: 7 painéis, atalhos e duplicações.
Estados 41–52. Evidência: nav "Ir para" com 7 atalhos (`patient-overview.tsx:420-438`)

- painéis Resumo clínico, Próximos passos, Sinais vitais, Segurança, Resultados,
  Últimos atendimentos, Documentos, Cadastro (`:446-1144`). Duplica: segurança do
  header (B-11) × painel Segurança; cadastro da aba Cadastro × prévia Cadastro;
  documentos × abas receitas/exames/atestados; narrativa do resumo (alergias/
  medicamentos em texto, `:462-466`) × listas estruturadas. A tarefa "entender o
  paciente em 30 segundos" compete com tudo. Correção: cortar a nav de atalhos,
  manter resumo+segurança+próximos passos visíveis e rebaixar documentos/cadastro
  a links para as abas próprias. Esforço G (decisão de produto).

**B-17 · média · #10+#7** — "Carregando…" em texto por seção, sem skeleton, com salto de altura.
Estados 42, 45, 47–52. Evidência: `patient-overview.tsx:94`
`ResourceContent` retorna só `<output>Carregando…</output>`; cada painel cresce
quando o dado chega, empurrando os de baixo. A aba linha usa spinner+texto
(`index.tsx:604`) e o prontuário usa skeleton (`index.tsx:429-439`) — três
padrões na mesma área. Correção: skeleton único no formato de cada painel
(linhas de PreviewList) e mesmo padrão na linha do tempo. Esforço M.

**B-18 · média · #2+#5** — Descrições de seção que repetem o título e painel dentro de painel.
Estados 42–52. Evidência: "Resumo clínico / Registro do profissional"
(`patient-overview.tsx:447`), "Resultados laboratoriais / Resultados mais recentes
por analito e unidade; histórico completo disponível abaixo." (`:858-861`),
"Documentos e arquivos / Registros emitidos e arquivos arquivados…" (`:989-992`),
"Cadastro / Dados demográficos e contatos." (`patient-edit-panel.tsx:64`),
"Linha do tempo / Registros clínicos em ordem cronológica…" (`timeline-panel.tsx:143-146`);
disclosures abrem outro `Panel` com `SectionHeader` repetindo o título
(`clinical-summary-panel.tsx:66-70`, `safety-panel.tsx:127-131`,
`vitals-panel.tsx:139-141`). Exceção legítima: "ausência de registro não significa
ausência da condição" (`:788`) e "prescrições não confirmam uso atual" são aviso
clínico, ficam. Correção: apagar as descrições decorativas e o Panel/SectionHeader
interno dos disclosures. Esforço P.

**B-19 · média · #8** — Linhas de prévia não são clicáveis; só linkzinho de texto no fim.
Estados 45, 50, 51, 54. Evidência: `PreviewList` renderiza título/detalhe sem alvo
(`patient-overview.tsx:153-183`); ação é link pequeno "Abrir atendimento"
(`:969-974`), "Abrir documento e opções de entrega" (`:306-320`, também copy
longa, #4) ou "Abrir na agenda" (`:567-576`). Na linha do tempo, o card inteiro é
morto e só "Abrir atendimento" clica (`timeline-panel.tsx:61-70,196-217`).
Correção: linha/card clicável quando há destino único; link vira chevron/pista.
Esforço M.

**B-20 · média · #6** — Badge em todo card da linha do tempo e em todo item de segurança.
Estados 48, 54. Evidência: `<Badge>{item.type}</Badge>` em todos os registros
(`timeline-panel.tsx:203`) — tipo é categoria, não exceção, e o título já sugere;
itens de segurança ganham badge âmbar quando ativos, todos eles
(`safety-panel.tsx:280-282`), inclusive medicamento comum. Correção: tipo em
texto discreto; badge só para o que exige ação (ex.: alergia ativa na lista de
gerenciamento, se for o caso). Esforço P.

**B-21 · baixa · #4** — Rótulos vagos recorrentes: "Mostrar mais", "Gerenciar…", "Resolver", "Salvar".
Estados 43, 48–51, 58. Evidência: `patient-overview.tsx:192,836,892`
("Mostrar mais (N)", "Gerenciar segurança e histórico", "Gerenciar exames
laboratoriais" — gerenciar o quê, exatamente?); `safety-panel.tsx:317` "Resolver"
para alergia/medicamento (resolver uma alergia?); botões "Salvar" nus em dialogs
(`patient-extended-panel.tsx:254`, `patient-header.tsx:724`). Correção: verbo +
objeto ("Mostrar mais atendimentos", "Editar segurança", "Marcar como resolvido",
"Salvar telefone"). Esforço P.

**B-22 · baixa · #4+#5** — Síntese por IA com dois botões quase iguais e avisos repetidos.
Estado 44. Evidência: `overview-ai-summary.tsx:118` "Verificar atualização" ao
lado de `:130` "Gerar novamente" — a diferença não é dedutível; disclaimer no topo
(`:134-136`) e outro no fim (`:252-255`); ícone Sparkles decorativo (`:97`).
Correção: um botão só ("Gerar síntese"/"Gerar novamente") e um aviso curto.
Esforço P. (Citações conferíveis e "não altera o prontuário" são bons — manter.)

### Linha do tempo e cadastro

**B-23 · média · #5+#9** — Cadastro duplicado em dois painéis e três modelos de salvar.
Estados 55, 57–60. Evidência: aba cadastro mostra `PatientEditPanel` (telefone/
e-mail/endereço editáveis no form, `patient-edit-panel.tsx:123-143`) ao lado de
`PatientExtendedPanel` com os mesmos contatos em cards + dialog por campo
(`patient-extended-panel.tsx:113-134,199-259`); salvar é "Salvar cadastro"
(`patient-edit-panel.tsx:173`), "Salvar perfil clínico"
(`patient-extended-panel.tsx:683`) ou "Salvar" no dialog — três escopos que o
usuário precisa adivinhar; "Exportar resumo do caso" mora no Perfil ampliado
(`:78-96`), longe do "Exportar" do header. Correção: um painel só de cadastro,
um salvar (ou salvar por seção com rótulo do escopo), exportações juntas.
Esforço G.

**B-24 · baixa · #10+#7** — Perfil ampliado pisca vazio antes de carregar.
Estados 57, 60. Evidência: sem `profile`, as seções somem e depois aparecem
(`patient-extended-panel.tsx:169`); grupos mostram "Nenhum grupo" durante o
carregamento (`:157-161`, só distingue erro); botão "Editar como conheceu" só
surge com profile (`:140`). Correção: skeleton do painel e estado vazio só após
resposta. Esforço P.

**B-25 · baixa · #9** — Convenções divergentes dentro da área.
Estados 14, 40, 54–55. Evidência: nascimento com `CalculatorDateInput` no drawer
(`components/patient-form.tsx:45-55`) e `<input type="date">` no cadastro
(`patient-edit-panel.tsx:85-89`); sexo/gênero com "Não informado" e "Desconhecido"
como opções distintas (`patient-form.tsx:66-71`); paginação numerada na lista ×
"Mostrar mais" no resumo/linha. Correção: um componente de data, fundir
não-informado/desconhecido, um padrão de "mais itens". Esforço M.

## 3. Conformidades (o que já está bom)

1. **Erro nunca vira vazio** (#10): lista, prontuário, segurança, linha do tempo e
   cada seção do resumo distinguem carregando/vazio/erro, com retry —
   `patient-directory.tsx:250-258`, `index.tsx:442-455,595-605`,
   `patient-overview.tsx:79-95`. Em prontuário, isso é segurança, não estética.
2. **Skeleton na lista e no prontuário** (#10): `ListSkeleton` de linhas e skeleton
   do header (`patients/index.tsx:88`, `index.tsx:433-437`) — o padrão certo,
   só falta estender ao resumo (B-17).
3. **Arquivar com desfazer** (#3/#5): sem confirmação modal para o reversível na
   prática — dialog pede motivo (auditoria) e o banner oferece Desfazer/Ver
   lixeira (`patients/index.tsx:135-199`).
4. **Exportação proporcional ao risco** (#2 exceção): identidade repetida,
   finalidade, checkbox e frase digitada antes de baixar JSON sem criptografia
   (`patient-header.tsx:476-583`); idem resumo do caso
   (`patient-extended-panel.tsx:81-92`).
5. **Alergias/alertas sem limite de exibição** no resumo
   (`patient-overview.tsx:825-829`) e bloqueio explícito quando a segurança não
   carrega ("Não prescreva até recarregar", `patient-header.tsx:326-332`) —
   exceção clínica aplicada corretamente.
6. **Teclado nas abas** (setas/Home/End, `index.tsx:171-198,534-556`) e checkbox
   de seleção separado do link da linha (`patient-directory.tsx:302-340`).

## 4. Não verificável só pelo código

- Altura real/quebra dos chips de segurança com muitos registros, e se a faixa
  empurra as abas de forma perceptível (B-13) — precisa renderizar.
- Contraste real dos tons de grupo/badge nos temas claro/escuro (B-02, B-11).
- Se o hover da linha da lista (B-01) é percebido como clicável — inferido do
  código, não testado com usuário.
- Comportamento do `Dialog`/`Drawer` de `@pluma/ui` quanto a foco/Esc em uso
  real (código lido: showModal, backdrop, trap de Tab — parece correto).
- Densidade percebida do resumo (B-16) em tela real com dados sintéticos
  realistas em cofre temporário; a contagem de painéis é do código, o incômodo
  é hipótese a validar com screenshot.
- Android/Electron: fora do escopo desta área (web renderizada no Electron;
  Android é cliente próprio).

## 5. Resumo quantitativo

- Estados auditados: 60.
- Achados: 25 (alta 3 — B-01, B-11, B-16; média 13; baixa 9).
- Regras mais violadas: #5 (excesso/duplicação), #4 (copy vaga), #6/#1
  (badge/cor sem exceção), #10/#7 (carregamento e deslocamento).
- Correções baratas primeiro (guia, ordem de auditoria): B-02, B-04, B-06,
  B-07, B-09, B-12, B-14, B-18, B-20, B-21, B-22 são remoção/copy de esforço P.
