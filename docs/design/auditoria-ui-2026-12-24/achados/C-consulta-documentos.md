# Auditoria UI — Área C: Consulta e documentos clínicos

- **Snapshot:** branch `dev`, commit `bad2f74` (24/12/2026), em `repo/`
- **Régua:** `guia-ui-unslop.md`, regras #1–#10
- **Método:** leitura do código-fonte (somente leitura; nenhum código alterado).
  Caminhos relativos a `repo/`. Segurança clínica vence estética: alertas de
  alergia/interação, bloqueio de emissão e aprovação explícita de proposta de
  IA foram tratados como exceção legítima, não como violação.
- **Escopo:** aba Consulta (workspace, editor, transcrição/áudio, propostas de
  IA, MedCalc embutido, condutas), abas Receitas/Exames/Atestados/Revisões,
  página `/encounters`, emissão/assinatura/entrega/impressão nesses fluxos.

## Resumo

A área é funcionalmente cuidadosa (bloqueios clínicos, identidade do paciente
na emissão, estados vazios só após resposta), mas visualmente densa: o
workspace da consulta empilha três sistemas de navegação e várias superfícies
simultâneas, e os painéis de documento colocam biblioteca, avisos e atalhos
antes do formulário principal. Há um caso claro de modal dentro de modal
(entrega ao paciente dentro da prévia de impressão). Badges aparecem para
estado normal/contagem em vários lugares. Carregamento usa três padrões
diferentes (skeleton, `LoadingNotice` textual, animações próprias por tipo de
proposta).

**Achados: 20** — 3 altos, 12 médios, 5 baixos. **Estados enumerados e
auditados: 78.**

---

## 1. Estados enumerados (todos auditados)

### 1.1 Página `/encounters` (`encounters-page.tsx`)

| #   | Estado                                                     | Gatilho no código                         | Auditado |
| --- | ---------------------------------------------------------- | ----------------------------------------- | -------- |
| 1   | Lista do mês atual                                         | `month` inicial = mês corrente (l.64–67)  | ✓        |
| 2   | Mês anterior/seguinte                                      | botões Chevron (l.195–218)                | ✓        |
| 3   | Busca com texto (debounce 200ms)                           | `search`/`debouncedSearch` (l.69, 87)     | ✓        |
| 4   | Filtro de status (todos/em andamento/concluídos)           | `status` (l.70, 220–234)                  | ✓        |
| 5   | Ordenação (recentes/antigos/paciente)                      | `sort` (l.71, 238–250)                    | ✓        |
| 6   | Carregando (3 skeletons)                                   | `encounters.isPending` (l.300–309)        | ✓        |
| 7   | Erro de carga + tentar novamente                           | `encounters.error` (l.310–317)            | ✓        |
| 8   | Vazio (mês/busca/filtro/lixeira — mesma mensagem)          | `isSuccess && !rows.length` (l.318–320)   | ✓        |
| 9   | Linha em andamento (badge azul)                            | `row.status !== "completed"` (l.354–356)  | ✓        |
| 10  | Linha concluída (badge slate)                              | `row.status === "completed"` (l.354)      | ✓        |
| 11  | Menu de ações da linha (abrir/renomear/finalizar/lixeira)  | `DropdownMenu` (l.369–401)                | ✓        |
| 12  | Modo seleção + seleção múltipla                            | `selecting`/`selected` (l.73–74, 322–339) | ✓        |
| 13  | Lixeira (lista + restaurar)                                | `trashed` (l.72, 357–367)                 | ✓        |
| 14  | Sem permissão de escrita (sem Novo/seleção/ações)          | `canWrite` false (l.86, 173, 265)         | ✓        |
| 15  | Modal iniciar atendimento                                  | `creating \|\| ?new=1` (l.415–425, 546)   | ✓        |
| 16  | Busca de paciente no modal: buscando/erro/vazio/resultados | `patients.*` (l.576–601)                  | ✓        |
| 17  | Modal iniciar: enviando/erro                               | `start.isPending/error` (l.641, 652–660)  | ✓        |
| 18  | Modal renomear (+ erro, salvando)                          | `renaming` (l.426–458)                    | ✓        |
| 19  | Modal enviar p/ lixeira, 1 ou N itens (+ motivo, erro)     | `trash.length > 0` (l.459–500)            | ✓        |
| 20  | Erro de mutação fora de modal                              | `change.error` (l.414)                    | ✓        |
| 21  | Toast sucesso restaurar/lixeira                            | `onSuccess` (l.131–144)                   | ✓        |

### 1.2 Aba Consulta — workspace (`encounter-workspace.tsx`, `consultation-panel.tsx`, `encounter-live.tsx`, `desktop-audio-bar.tsx`, `clinical-editor.tsx`)

| #   | Estado                                                                               | Gatilho                                  | Auditado |
| --- | ------------------------------------------------------------------------------------ | ---------------------------------------- | -------- |
| 22  | Sem atendimento ativo (iniciar/reabrir)                                              | `ClosedEncounterWorkspace` (l.245, 2203) | ✓        |
| 23  | Atendimento concluído: documentos, entrega, assinatura, histórico, reabrir           | l.2050–2200                              | ✓        |
| 24  | Ativo: cabeçalho + badge modalidade + Em andamento                                   | l.592–633                                | ✓        |
| 25  | Nav de etapas fixa (Gravação/Evolução/Revisar propostas/Condutas/Revisar e concluir) | l.635–693                                | ✓        |
| 26  | Status de geração de propostas na nav                                                | `recording \|\| generation` (l.684–693)  | ✓        |
| 27  | Barra de gravação desktop (idle/gravando/parando/erro)                               | `DesktopAudioBar` (l.695–710)            | ✓        |
| 28  | Celular conectado/pronto/gravando pelo celular                                       | `desktop-audio-bar.tsx` l.553–627        | ✓        |
| 29  | Aviso de silêncio ≥8s                                                                | `desktop-audio-bar.tsx` l.629–638        | ✓        |
| 30  | Aba Evolução (resumo obrigatório recolhido/expandido + editor)                       | `consultation-panel.tsx` l.849–1008      | ✓        |
| 31  | Aba Informações (título/data/gestação/amamentação/creatinina/TRS)                    | l.921–960                                | ✓        |
| 32  | Aba Contexto prévio (com/sem contexto)                                               | workspace l.909–917                      | ✓        |
| 33  | Documento adicional (modelo/em branco) + lixeira de documentos                       | l.766–800, 1242–1340, 968–992            | ✓        |
| 34  | Documento indisponível / erro ao carregar documentos                                 | l.959–967                                | ✓        |
| 35  | Uso de IA: não registrado/informado/sem IA/recusado + nota de apoio                  | l.807–888                                | ✓        |
| 36  | Editor: toolbar, link, tabela, SOAP, macros, ditado, preferências, modo foco         | `clinical-editor.tsx` l.888–1329         | ✓        |
| 37  | Modelo de evolução: selecionar/substituir (confirmação)/inserir no cursor            | `consultation-panel.tsx` l.1180–1290     | ✓        |
| 38  | Sincronizando evolução / desconectado                                                | l.996–1012                               | ✓        |
| 39  | Rascunho divergente (recuperar/usar compartilhada + confirmação)                     | l.1013–1044                              | ✓        |
| 40  | Erro ao proteger rascunho (tentar novamente/recarregar)                              | l.1052–1085                              | ✓        |
| 41  | Salvando/salvo/descartar rascunho (confirmação)                                      | l.1086–1145                              | ✓        |
| 42  | Carregando/erro do rascunho criptografado (editor bloqueado)                         | l.824–827, 1326–1335                     | ✓        |
| 43  | Dock Transcrição: carregando/vazio/erro/trechos/interim                              | `encounter-live.tsx` l.152–275           | ✓        |
| 44  | Badge de gravação (gravando/pronto/sem gravação/desconectado)                        | `encounter-live.tsx` l.170–208           | ✓        |
| 45  | Atribuir papel clínico por trecho                                                    | l.227–260                                | ✓        |
| 46  | QR conectar celular (escolher/captura/conectar/erro)                                 | `MobileCapturePairing`, l.278–437        | ✓        |
| 47  | Dock Condutas: Sinais/Labs/Receitas/Exames/Atestados (só ativa visível)              | workspace l.1040–1238                    | ✓        |
| 48  | Condutas carregando/erro (bloqueadas)                                                | `recordsState !== "ready"` (l.1219–1238) | ✓        |
| 49  | Receitas bloqueadas (segurança carregando/erro)                                      | l.1172–1190                              | ✓        |
| 50  | Sem permissão de escrita (somente leitura)                                           | `canWrite` false em todo o workspace     | ✓        |
| 51  | Acesso ao vivo encerrado (auth-error)                                                | l.583–589                                | ✓        |
| 52  | Modal adicionar documento (modelo/em branco, erro, criando)                          | l.1242–1340                              | ✓        |
| 53  | Modal concluir: campos pendentes/preenchidos/gravando/erro/concluindo                | `encounter-completion-review.tsx`        | ✓        |
| 54  | Modal prévia de impressão: selecionar/conferir/erro/imprimir                         | `print-preview-modal.tsx`                | ✓        |
| 55  | Modal entregar ao paciente **dentro** da prévia de impressão                         | `print-preview-modal.tsx` l.214–220      | ✓        |

### 1.3 Propostas de IA e MedCalc embutido (`encounter-ai-sidebar.tsx`, `encounter-audio-review.tsx`, `encounter-calculators.tsx`)

| #   | Estado                                                            | Gatilho                                         | Auditado |
| --- | ----------------------------------------------------------------- | ----------------------------------------------- | -------- |
| 56  | IA não configurada (escores/prescrições) + link de configuração   | l.183–196                                       | ✓        |
| 57  | Descoberta automática desativada                                  | l.224–228                                       | ✓        |
| 58  | Gerando proposta (scribe/escore/rx, animação por tipo) + cancelar | l.237–283                                       | ✓        |
| 59  | Geração cancelada / erro / vazia (sem dados suficientes)          | l.284–322                                       | ✓        |
| 60  | Proposta Scribe p/ revisão (conflito "Mantido texto manual")      | l.611–660                                       | ✓        |
| 61  | Proposta de escore (campos faltantes/aprovar/inserir)             | `ScoreReview`                                   | ✓        |
| 62  | Proposta de prescrição (warnings/blocking/override/aprovar)       | `RxReview` + `EmissionReviewDialog` l.1020–1038 | ✓        |
| 63  | Modal escolher calculadora (busca/vazio/10 de N)                  | `encounter-calculators.tsx` l.41–81             | ✓        |
| 64  | Sugestões do acervo: carregando/vazio/busca/cards/red flags       | l.424–560                                       | ✓        |
| 65  | Modal revisar ponto de áudio (ouvir/confirmar/editar/ignorar)     | `encounter-audio-review.tsx` l.133–262          | ✓        |

### 1.4 Documentos: Receitas/Exames/Atestados/Revisões e emissão

| #   | Estado                                                                                              | Gatilho                                                 | Auditado |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------- |
| 66  | Aba carregando/erro/bloqueada (receitas, exames, atestados, revisões)                               | `index.tsx` l.656–790 (`DataState`)                     | ✓        |
| 67  | Receitas: aviso SNCR + biblioteca + chips frequentes + formulário                                   | `prescription-panel.tsx` l.532–760                      | ✓        |
| 68  | Receita: rascunho de protocolo/cópia/edição (banners)                                               | l.555–600                                               | ✓        |
| 69  | Exames: grupos/duplicar/formulário/divulgação CID/mínimo necessário                                 | `exam-request-panel.tsx` l.313–470                      | ✓        |
| 70  | Atestados: tipo/campos por finalidade/conferência                                                   | `certificate-panel.tsx` l.265–455                       | ✓        |
| 71  | Opções de emissão (destino/timbrado/solicitante/representante/motivo alteração)                     | `document-review-ui.tsx` l.60–220                       | ✓        |
| 72  | Fora de atendimento: motivo obrigatório + aviso de salvamento                                       | painéis, ex. `prescription-panel.tsx` l.523–527         | ✓        |
| 73  | Modal revisão de emissão: identidade/alertas blocking/warning+override/emitindo/erro/contexto mudou | `emission-review-dialog.tsx`                            | ✓        |
| 74  | Histórico de documentos emitidos (editar com revisão/abrir entrega)                                 | `record-list.tsx` + painéis                             | ✓        |
| 75  | Labs: histórico/busca/vazio/correção/importar laudo (OCR revisão)                                   | `labs-panel.tsx`, `lab-import.tsx` l.194–421            | ✓        |
| 76  | Documentos arquivados (arquivar/abrir)                                                              | `patient-documents-panel.tsx` l.240–412                 | ✓        |
| 77  | Revisões: buscar registro/selecionar/sem resultado/histórico (skeleton)                             | `revision-panel.tsx`, `revision-history.tsx` l.54–55    | ✓        |
| 78  | Somente leitura nas abas de documento                                                               | `canWrite` false, ex. `certificate-panel.tsx` l.420–422 | ✓        |

---

## 2. Achados

### C-01 — Modal dentro de modal na entrega ao paciente · #3 · **alta** · esforço M

- **Estado:** 54–55 (prévia de impressão → entregar ao paciente).
- **Evidência:** `print-preview-modal.tsx:226-232` renderiza
  `<ShareSignedDocumentsDialog>` dentro do `<dialog id="encounter-print-preview">`;
  o diálogo de entrega é outro `<dialog aria-modal>` em
  `patient-document-share.tsx:152-198`. Botão que abre: "Entregar ao paciente"
  (`print-preview-modal.tsx:155-165`).
- **Por que viola:** dois overlays empilhados; Esc fecha uma camada só e o
  médico volta para uma prévia que talvez já não corresponda ao que entregou.
  É exatamente o caso que o guia cita para assinatura/documento.
- **Correção:** entrega vira estado do mesmo modal (troca o conteúdo da
  prévia, com "Voltar à prévia") ou fecha a prévia antes de abrir a entrega.
  Nunca os dois `<dialog>` abertos ao mesmo tempo.

### C-02 — Workspace com três navegações e superfícies simultâneas · #5 · **alta** · esforço G

- **Estado:** 24–35, 47 (consulta ativa).
- **Evidência:** ao mesmo tempo na tela: cabeçalho com 2 botões
  (`encounter-workspace.tsx:605-633`), nav fixa de etapas com 5 itens
  (l.635-693), barra de gravação (l.695-710), abas de documentos do
  atendimento (l.719-801), bloco "Uso de IA" (l.807-888), editor com toolbar
  completa, badges de registros vinculados (l.999-1004) e dock lateral com
  3 botões + 5 tipos de conduta (l.1020-1068). A nav de etapas duplica o dock
  ("Revisar propostas"/"Condutas" existem nos dois, l.660-679 vs. l.1024-1044)
  e as condutas duplicam as abas do prontuário (Receitas/Exames/Atestados).
- **Por que viola:** a tarefa da tela é atender e registrar; três sistemas de
  navegação para os mesmos destinos cobram leitura e decisão a cada olhar.
  É o "excesso de superfícies simultâneas" já diagnosticado em 2026-12-08,
  ainda presente nesta área.
- **Correção:** um sistema só. Manter o dock (Transcrição/Propostas/Condutas)
  e apagar a nav de etapas, ou o contrário; "Revisar e concluir" fica como
  único CTA primário fixo. Badges de contagem saem (C-04). Gravação recolhe
  para uma linha quando idle.

### C-03 — Painel de Receitas: aviso longo e atalhos antes do formulário · #5/#2 · média · esforço P

- **Estado:** 67–68, principalmente dentro da conduta (dock de 22–27rem,
  `encounter-workspace.tsx:712`).
- **Evidência:** antes do primeiro campo de medicamento aparecem, nesta ordem:
  descrição da seção (`prescription-panel.tsx:534`), aviso longo sobre SNCR
  (l.545-547; texto em `packages/contracts/src/clinical/prescription.ts:134-135`),
  a biblioteca recolhida (nasce fechada, `rx-library.tsx:47-58` — correto),
  chips de medicamentos frequentes e "Duplicar última" (l.601-640). Só então
  o formulário. Ao abrir a biblioteca dentro do dock estreito, são 4 filtros
  (buscar protocolo, buscar fármaco, cenário, especialidade,
  `rx-library.tsx:118-145`) + sugestões + favoritos + seletor antes de
  qualquer campo de medicamento.
- **Por que viola:** quem já sabe o que vai prescrever passa por descrição,
  aviso de 4 linhas e fileira de chips para chegar ao campo. O aviso SNCR é
  importante, mas é permanente e
  igual em toda receita — vira paisagem e deixa de ser lido justamente quando
  a receita é controlada.
- **Correção:** formulário primeiro, chips frequentes junto do campo de
  medicamento (não acima do painel). Aviso SNCR: uma linha com
  link, ou destaque só quando o medicamento é controlado/antimicrobiano
  (aí ele é exceção e merece a caixa). Descrição da seção sai (C-06).

### C-04 — Badges para estado normal e contagem · #6 · média · esforço P

- **Estados:** 9–10, 24, 44, 53, 64, 67.
- **Evidência:** toda linha de `/encounters` tem badge, inclusive "Concluído"
  que é o estado esperado (`encounters-page.tsx:354-356`); badge de
  modalidade Presencial/Telemedicina sempre (`encounter-workspace.tsx:596-598`);
  quatro badges de contagem incluindo zeros — "0 sinais, 0 receitas…"
  (l.1000-1003); badge com a contagem de sugestões do acervo
  (`encounter-ai-sidebar.tsx:446`); badge de cenário em cada protocolo
  (l.498) e badges coloridos de dose/via/frequência/duração na biblioteca
  (`rx-library.tsx:313-316`); badge "Registro de emissão" repetido em cada
  documento no modal de conclusão (`encounter-completion-review.tsx:73`).
- **Por que viola:** se tudo tem selo, o selo que importa (gravando, atrasado,
  bloqueado) não salta. Contagem é texto, não selo.
- **Correção:** status normal vira texto ou some; contagens viram texto
  ("3 receitas vinculadas" numa linha só, omitindo zeros); dose/via/frequência
  viram texto corrido. Manter badge só em: gravando, bloqueado, pendente de
  assinatura, exceção clínica.

### C-05 — Linha de atendimento só clicável no título · #8 · média · esforço P

- **Estado:** 9–11.
- **Evidência:** em `/encounters` só o título é botão
  (`encounters-page.tsx:343-351`); paciente/data e o resto da linha são
  mortos, e ainda há menu `…` com "Abrir atendimento" duplicando o clique
  (l.375-377).
- **Por que viola:** alvo pequeno longe de onde o olho está; dois caminhos
  para a mesma ação.
- **Correção:** linha inteira clicável (hover de ponta a ponta, foco visível),
  menu `…` só com ações secundárias (renomear/finalizar/lixeira), checkbox de
  seleção como área própria sem navegar. Na lixeira, manter sem navegação.

### C-06 — Texto que repete o título ou explica o óbvio · #2 · média · esforço P

- **Estados:** 54, 56–58, 67, 69, 70, 77.
- **Evidência:** descrições de seção que parafraseiam o título e o botão:
  "Preencha todos os medicamentos e revise a emissão antes de confirmar"
  (`prescription-panel.tsx:534`), idem Exames (`exam-request-panel.tsx:315`),
  Atestados (`certificate-panel.tsx:267`), Revisões (`revision-panel.tsx:128`);
  parágrafo de 3 frases no topo da prévia de impressão
  (`print-preview-modal.tsx:173-177`); linha "Cloud ZDR segue a política de
  proteção configurada e autorizada" durante toda geração de proposta
  (`encounter-ai-sidebar.tsx:269-271`); caixa "Conferência de conteúdo" cujo
  conteúdo é dizer que a conferência virá depois (`certificate-panel.tsx:410-416`);
  "A descoberta automática está desativada. Você pode escolher uma calculadora
  acima" (l.224-228) logo abaixo do botão de escolher calculadora.
- **Por que viola:** cada frase cobra leitura em toda visita e não muda
  nenhuma decisão; a caixa de conferência vazia ainda ocupa meia tela no
  layout largo.
- **Correção:** apagar descrições de seção; prévia de impressão fica com uma
  frase; nota de ZDR vai para configurações/primeiro uso; caixa de
  conferência some até existir prévia real para mostrar.

### C-07 — Três padrões de carregamento na mesma área · #10 · média · esforço M

- **Estados:** 6, 42–43, 56–59, 64, 66, 75, 77.
- **Evidência:** skeleton só em `/encounters` (`encounters-page.tsx:304-306`),
  cabeçalho do prontuário (`index.tsx:434-436`) e revisões
  (`revision-history.tsx:54-55`). O resto usa `LoadingNotice` textual
  ("Carregando transcrição...", `encounter-live.tsx:265`; "Carregando
  acervo…", `rx-library.tsx:190`), `DataState` nas abas (`index.tsx:665-790`)
  e, na geração de IA, três animações decorativas diferentes por tipo de
  proposta (`DotSquare`/`NoiseRings`/`DotCircle`,
  `encounter-ai-sidebar.tsx:240-261`).
- **Por que viola:** um skeleton só, no formato do conteúdo. Texto
  "Carregando…" não reserva o formato final e a tela salta quando o conteúdo
  chega (liga com C-08); animação por tipo é enfeite que finge ser sistema.
- **Correção:** skeleton de linhas/cards reutilizável em transcrição, acervo,
  abas de documento e propostas; geração de IA com um indicador só + texto do
  estado ("Redigindo rascunho clínico…" já está bom, a animação é que sobra).

### C-08 — Blocos condicionais empurram o conteúdo e o CTA · #7 · média · esforço M

- **Estados:** 26, 29, 39–41, 58, 68–70.
- **Evidência:** banners que nascem acima do formulário quando o estado muda
  (rascunho de protocolo/cópia/edição, `prescription-panel.tsx:555-600`;
  idem exames/atestados), aviso de silêncio que aparece na barra de gravação
  (`desktop-audio-bar.tsx:629-638`), texto de geração que entra na nav fixa
  (`encounter-workspace.tsx:684-693`), divergência de rascunho e erro de
  proteção abaixo do editor empurrando Salvar/Descartar
  (`consultation-panel.tsx:1013-1085`).
- **Por que viola:** nada pode mudar de lugar depois que o médico já está
  lendo ou indo clicar — em consulta, com paciente na frente, isso é clique
  errado em potencial.
- **Correção:** área de avisos com espaço reservado acima do formulário (ou
  avisos sobrepostos que não empurram), status de geração em largura fixa na
  nav, Salvar/Descartar em barra fixa do painel. Verificar com rede/CPU
  limitadas medindo a posição do CTA.

### C-09 — Editor com densidade de processador de texto · #5 · média · esforço M

- **Estado:** 36.
- **Evidência:** toolbar com título, fonte, tamanho, cor do texto, realce,
  alinhamento, listas, tabela, link, macros, ditado, SOAP, preferências e
  modo foco (`clinical-editor.tsx:898-1329`), somada a dois seletores de
  modelo (modelo + modo de aplicação) acima do editor
  (`consultation-panel.tsx:967-978, 1263-1290`).
- **Por que viola:** evolução clínica é texto estruturado, não documento
  diagramado; cor/fonte/realce são exatamente o enfeite que o guia manda
  remover, e cada controle compete com a escrita.
- **Correção:** toolbar mínima (título, negrito, lista, tabela, ditado, SOAP);
  fonte/tamanho/cor/realce saem ou vão para preferências; modo de aplicação
  do modelo vira pergunta só quando há conteúdo (a confirmação já existe).

### C-10 — Sidebar de IA: 4 ações + 2 painéis sempre abertos · #5 · média · esforço M

- **Estados:** 56–64.
- **Evidência:** painel "Propostas de IA" com 4 botões de geração
  (`encounter-ai-sidebar.tsx:198-223`) e, logo abaixo, segundo painel
  "Sugestões do acervo clínico" sempre visível com busca própria (l.424-466),
  duplicando a biblioteca de prescrições que já existe na conduta Receitas
  (`rx-library.tsx`) — dois lugares para buscar protocolo na mesma consulta.
  Placeholder com número fixo no código: "Buscar nos 132 protocolos"
  (l.459), que envelhece sozinho.
- **Por que viola:** duas superfícies de sugestão competindo; a segunda nem é
  proposta de IA, é acervo — mora na conduta Receitas.
- **Correção:** sugestões do acervo saem da sidebar (ficam na biblioteca da
  conduta); sidebar fica só com propostas e seu estado. Placeholder sem
  contagem fixa.

### C-11 — Modal de iniciar atendimento com 7 campos · #5 · média · esforço P

- **Estado:** 15–17.
- **Evidência:** paciente, modalidade, áudio, modelo inicial, título e
  contexto prévio antes de começar (`encounters-page.tsx:556-640`).
- **Por que viola:** iniciar atendimento deveria ser paciente + começar;
  título/contexto/modelo têm lugar próprio dentro da consulta (abas
  Informações/Contexto e seletor de modelo no editor).
- **Correção:** modal só com paciente (e modalidade/áudio se forem decisão do
  momento); título, contexto e modelo saem — já existem dentro do workspace.

### C-12 — Copy que promete o que o clique não faz · #4 · média · esforço P

- **Estados:** 24, 34, 47, 54.
- **Evidência:** botão "Assinar e imprimir" (`encounter-workspace.tsx:622-632`)
  abre a prévia de impressão — não assina nada; a assinatura manuscrita é
  depois de imprimir e a digital é outro fluxo. "Condutas rápidas"
  (l.1029) abre painéis completos de formulário, nada rápidos. "Documento
  indisponível." sem ação de recuperação (l.959-961). Vazio genérico
  "Nenhum atendimento encontrado." igual para mês vazio, busca sem resultado
  e lixeira vazia (`encounters-page.tsx:319`), sem dizer o que fazer.
- **Por que viola:** botão tem que prever o clique; vazio tem que dizer o que
  falta e o próximo passo.
- **Correção:** "Imprimir documentos" / "Entregar documentos"; "Condutas";
  documento indisponível com "Recarregar documentos"; vazios específicos
  ("Nenhum atendimento em dezembro de 2026." / "Nada para esta busca. Limpar
  busca" / "A lixeira está vazia.").

### C-13 — Cor como código em campos de prescrição e conclusão · #1/#6 · baixa · esforço P

- **Estados:** 53, 64, 67.
- **Evidência:** dose verde, via azul, frequência/duração slate em cada opção
  de protocolo (`rx-library.tsx:313-316`) — cor sem significado, só
  categorização visual; no modal de conclusão, os 3 campos viram caixas
  verdes/âmbar mesmo quando está tudo preenchido
  (`encounter-completion-review.tsx:44-60`).
- **Correção:** texto corrido nos protocolos; na conclusão, só o pendente
  ganha destaque âmbar, preenchido fica neutro com ✓.

### C-14 — Seletor de papel clínico em cada trecho transcrito · #5 · baixa · esforço P

- **Estado:** 45.
- **Evidência:** cada turno da transcrição renderiza um `<Select>` de papel
  clínico (`encounter-live.tsx:227-253`), mesmo quando o papel já está
  atribuído e ninguém vai mexer.
- **Correção:** papel como texto; clique no papel abre a troca (edição sob
  demanda), ou seletor só nos trechos não atribuídos — que são a exceção.

### C-15 — Histórico de documentos como cards grandes não clicáveis · #8/#5 · baixa · esforço P

- **Estados:** 74, 76.
- **Evidência:** `RecordList` renderiza cada documento como card com corpo
  inteiro e botões dentro (`record-list.tsx:28-51`); em atestados o corpo é o
  texto completo do atestado (`certificate-panel.tsx:432-450`). Lista longa
  vira rolagem de documentos inteiros para achar um.
- **Correção:** linha compacta (tipo, data, status) clicável inteira que
  expande ou abre a entrega; corpo completo só no documento aberto.

### C-16 — Duas confirmações para o mesmo tipo de descarte · #3/#2 · baixa · esforço P

- **Estados:** 37, 39–41.
- **Evidência:** confirmações de substituir evolução, recarregar versão,
  descartar rascunho e substituir por modelo usam o mesmo `useConfirmDialog`
  (`consultation-panel.tsx:1018, 1068, 1103, 1218`), mas o descarte de
  rascunho de formulário tem diálogo próprio via `formDraft.discardDialog`
  (ex. `prescription-panel.tsx:522`). Não é modal aninhado — é inconsistência
  de padrão para a mesma decisão.
- **Correção:** um componente de confirmação destrutiva só, com título =
  ação, descrição = consequência, botão = verbo da ação (já é o padrão do
  `useConfirmDialog`; aposentar o outro).

### C-17 — Busca de atendimentos só procura no mês exibido, sem dizer · #4 · **alta** · esforço P

- **Estado:** 3, 8.
- **Evidência:** a query combina busca + mês (`encounters-page.tsx:88-95`),
  mas o campo diz só "Buscar atendimento..." (l.185). Procurar atendimento de
  outro mês retorna "Nenhum atendimento encontrado."
- **Por que viola:** copy que esconde o escopo induz erro de leitura com
  potencial clínico — concluir que o registro não existe.
- **Correção:** busca global (mês volta ao limpar a busca) ou rótulo honesto
  "Buscar neste mês", com ação de limpar no estado vazio (C-12).

### C-18 — Erro da lista com cara de vazio; falhas silenciosas · #10/#4 · média · esforço P

- **Estados:** 7, 15–17, 66.
- **Evidência:** erro de `/encounters` usa o mesmo `EmptyState` do vazio, com
  `error.message` cru (`encounters-page.tsx:310-317`), enquanto as abas já têm
  `DataState` de erro vermelho e distinto (`index.tsx:854-867`). Erro ao
  carregar modelos no modal de iniciar nunca é renderizado — o select fica só
  com "Evolução em branco" (l.526-531, 619-634). Sessão carregando é tratada
  como viewer sem sinal visual, e os botões surgem depois, deslocando o
  cabeçalho (l.86, 173).
- **Correção:** erro no padrão `DataState` com mensagem própria + retry;
  aviso inline de modelos indisponíveis; reservar o espaço das ações enquanto
  a sessão carrega.

### C-19 — Trocar mês/busca apaga a lista e volta ao skeleton · #10/#7 · média · esforço P

- **Estados:** 2–6, 13.
- **Evidência:** query sem `placeholderData` (`encounters-page.tsx:96-99`) e
  skeleton de 3 caixas `h-16` sem o formato da lista final (l.300-309, 320).
  Cada troca de mês/filtro substitui a lista inteira e salta a altura.
- **Correção:** manter a lista anterior durante a atualização, com indicação
  discreta; skeleton só na primeira carga, no formato das linhas.

### C-20 — Lixeira: confirmação modal para ação reversível, sem Desfazer · #3 · baixa · esforço M

- **Estados:** 13, 19, 21.
- **Evidência:** enviar para lixeira é reversível (existe Restaurar,
  `encounters-page.tsx:357-367`), mas exige modal com motivo (l.459-500) e o
  toast de sucesso não oferece Desfazer (l.137-145). Renomear também é modal
  de um campo (l.426-458); "Renomear" em atendimento em andamento nem renomeia,
  navega para a consulta (l.380-388) — copy que não prevê o clique (#4).
- **Correção:** se o motivo não for exigência de auditoria, executar direto
  com Desfazer no toast; se for, manter o modal e documentar. Renomear
  inline ou rótulo "Editar informações" no em andamento.

---

## 3. Conformidades (o que já está certo)

1. **Sem borda esquerda colorida nem cor decorativa em lista** em toda a área:
   varredura por `border-l-*`/`borderLeft` não encontrou nenhum uso. #1 ✓
2. **Emissão bloqueada de verdade:** com alerta `blocking`, o modal de revisão
   nem renderiza o botão de confirmar e lista os alertas com fonte clínica;
   warning exige checkbox + motivo escrito (`emission-review-dialog.tsx:95-141`).
   Identidade do paciente (nome, nascimento, CPF) fixa no topo do modal
   (l.84-91). Exceção clínica correta de #2/#6. ✓
3. **Estado vazio só depois da resposta:** `/encounters`, transcrição e labs
   distinguem carregando/vazio/erro sem flash de vazio
   (`encounters-page.tsx:300-320`, `encounter-live.tsx:263-272`,
   `labs-panel.tsx:544-559`). #10 ✓ (o padrão de carregamento é que varia, C-07)
4. **Escolhas como botões de largura total:** resultados de paciente no modal
   de iniciar (`encounters-page.tsx:590-600`) e calculadoras no seletor
   (`encounter-calculators.tsx:24-37`) são alvos grandes e únicos. #8 ✓
5. **Proposta de IA nunca se aplica sozinha:** Scribe/escore/prescrição exigem
   revisão e aprovação explícita, com conflito preservando o texto manual
   ("Mantido texto manual", `encounter-ai-sidebar.tsx:646`). ✓

## 4. Não verificável só pelo código

- Densidade real em viewport de consultório (1366×768, tablet, celular) e em
  modo escuro — precisa screenshot com dados sintéticos.
- Layout shift medido (CLS) e posição do CTA com rede lenta; C-08 é inferência
  estrutural a partir de blocos condicionais, não medição.
- Comportamento de foco/Esc com os dois diálogos de C-01 abertos, e retorno
  de foco ao fechar cada modal.
- Volume real de dados: lista de transcrição longa, muitos documentos
  adicionais como abas, histórico com dezenas de receitas (C-15 piora com
  volume, mas o ponto de virada é empírico).
- Saída impressa/PDF dos documentos e fluxo de assinatura VIDaaS fora desta
  área (só o ponto de entrada foi auditado).
- Android: esta área foi auditada na web/Electron; paridade mobile não foi
  verificada aqui.

## 5. Ordem sugerida de correção

1. **Remoção pura (#5/#2/#6):** C-03, C-04, C-06, C-10, C-11, C-13, C-14.
   Correção de leitura (#4): C-17 junto, é barata e evita erro clínico de interpretação.
2. **Copy e alvo (#4/#8):** C-05, C-12, C-15.
3. **Interação (#3):** C-01, C-16.
4. **Estrutura (#5):** C-02, C-09 — mexem em fluxo, pedem screenshot
   antes/depois e teste de teclado.
5. **Carregamento (#10/#7):** C-07, C-08, C-18, C-19, com medição em rede limitada.
