# F — Auditoria de UI do app Android (Pluma Health) contra o guia unslop

- **Snapshot:** branch `dev`, commit `bad2f74` (24/12/2026), em `~/workspace/pluma-ui-auditoria/repo`
- **Régua:** `~/workspace/pluma-ui-auditoria/guia-ui-unslop.md` (10 regras #1–#10)
- **Escopo:** `apps/android/src` inteiro — shell, portas de entrada (conexão/QR/login/cofre), painel, agenda, lista de espera, atendimentos, pacientes, pendências, notificações, auditoria, prontuário (todas as abas), consulta, captura/microfone, documentos, emissões, assinatura, impressão, exportação, MedCalc, biblioteca, assistente e configurações. Somente leitura; nenhum código alterado.
- **Método:** três frentes (F1 shell/agenda/pacientes/operações; F2 prontuário/consulta; F3 MedCalc/biblioteca/assistente/configurações), cada uma enumerando todos os estados implementados no código e auditando cada estado contra as 10 regras. Achados renumerados F-01…F-73 nesta consolidação (origem indicada em cada seção). Segurança clínica vence estética: alertas de alergia/críticos e confirmações de ação irreversível foram tratados como exceção legítima, não violação.

## Resumo executivo

- **267 estados enumerados e auditados** (F1: 50 · F2: 134 · F3: 83; primitivas compartilhadas como `SelectField`/`Load` aparecem em mais de uma frente porque são usadas em todas).
- **73 achados: 20 alta, 40 média, 13 baixa.**
- **Violação mais sistêmica:** modal dentro de modal (#3) — `SelectField` é um `Dialog`/`Modal` (`ui.tsx:423`) e a confirmação global (`clinical-alert.tsx:56`) empilha sobre qualquer diálogo; afeta agendamento, paciente, pendência, documento, exportação, evolução e editor de modelo.
- **Segunda sistêmica:** nenhum skeleton no cliente inteiro (#10/#7) — `grep -ri skeleton` = 0; todo carregamento é spinner/texto "Carregando…" e o conteúdo salta ao chegar.
- **Terceira:** badges em toda linha (#6) — status normal com selo colorido na agenda/painel, 4 badges fixos no cabeçalho do prontuário, até 6 por item na biblioteca.
- **Densidade (#5):** consulta e resumo empilham painéis; configurações são páginas monolíticas com dezenas de interruptores abertos; header do shell tem até 6 alvos + título duplicado com a tela.
- **Toque (#8):** botões principais são 44dp (correto), mas chips (32dp), segmentado (36dp) e abas (38dp) — as primitivas mais tocadas — ficam abaixo de ~40dp; várias listas usam card + botão "Abrir…" em vez de linha inteira clicável.

### Os 10 achados mais importantes

1. **F-01/F-17 (alta, #3)** — Modal dentro de modal via `SelectField` em todo o app.
2. **F-02 (alta, #3)** — Confirmação global empilha sobre diálogo aberto.
3. **F-16 (alta, #6)** — Cabeçalho do prontuário sempre com 4 badges coloridos, inclusive "sem registro"; alergia real compete com selo decorativo.
4. **F-03/F-21/F-50 (alta, #10/#7)** — Zero skeleton; loading genérico e salto de layout em todas as listas.
5. **F-04 (alta, #6)** — Até 3 badges por card na agenda/painel, status normal incluído.
6. **F-19/F-20 (alta, #5)** — Densidade da consulta (gravação+IA+campos+revisões+evolução) e do resumo (labs duplicados com Exames).
7. **F-51 (alta, #6/#5/#1)** — Biblioteca: até 6 badges coloridos + texto integral em cada cartão da lista.
8. **F-09/F-22/F-53 (alta, #8)** — Alvos de toque de 32–38dp nas primitivas de filtro/aba/segmentado.
9. **F-52 (alta, #5)** — Configurações monolíticas (IA, Horários, Backup) com tudo aberto de uma vez.
10. **F-49 (alta, #4)** — Toda confirmação destrutiva termina em "Confirmar" genérico; pendente vira "Aguarde…".

### Conformidades (síntese; detalhe em cada frente)

- Botões `Action`/`IconButton` com 44dp e `hitSlop` compensatório; `Row` com linha inteira clicável e 48dp.
- Carregando/vazio/erro são estados distintos, sem flash de estado vazio nas frentes F1/F3.
- Offline explícito ("Conexão interrompida") com ações de recuperação, sem fingir modo offline.
- Copy literal nas portas de entrada e consequência explícita na chave de recuperação/assinatura.

### Não verificável só pelo código (síntese)

Renderização real em aparelho (fontScale, larguras, tema escuro, contraste dos tokens), comportamento do voltar com Modals empilhados, permissão de câmera/microfone e módulos nativos, impressão/QR, layout shift medido, frequência real de badges/itens com dados de clínica, conteúdo vindo de catálogo/servidor.

---

# F1 — Shell, portas de entrada, agenda, pacientes, operações (Android)

Auditoria somente leitura, snapshot `bad2f74`, contra o guia unslop (#1–#10).
Escopo: `App.tsx`, `workspace.tsx`, `auth.tsx`, `scoped-capture.tsx`,
`clinical-alert.tsx`, `ui.tsx`, `screens/daybook.tsx`, `screens/calendar.tsx`,
`screens/waitlist.tsx`, `screens/patients/directory.tsx`, `screens/controls.tsx`,
`screens/operations.tsx`. Caminhos relativos a `apps/android/src/`.

## Estados enumerados e auditados

| #   | Tela / estado                                                                              | Tipo                 | Onde                               | Auditado |
| --- | ------------------------------------------------------------------------------------------ | -------------------- | ---------------------------------- | -------- |
| 1   | Conectar à clínica (formulário endereço)                                                   | tela                 | App.tsx:674                        | sim      |
| 2   | Captura de consulta (entrada QR)                                                           | tela                 | App.tsx:674                        | sim      |
| 3   | Escanear QR Code (câmera/permissão)                                                        | tela nativa          | App.tsx:695                        | sim*     |
| 4   | Conectar ao servidor (confirmar rotas)                                                     | tela                 | App.tsx:583                        | sim      |
| 5   | Conferir servidor de captura                                                               | tela                 | App.tsx:629                        | sim      |
| 6   | Erro de conexão no formulário                                                              | erro                 | App.tsx:719                        | sim      |
| 7   | Checking (conectando ao hub)                                                               | carregando           | App.tsx:390                        | sim      |
| 8   | Conexão interrompida (offline) + reconectar/rota alternativa/trocar servidor               | offline/erro         | App.tsx:406                        | sim      |
| 9   | Restaurando cofre                                                                          | carregando           | App.tsx:406                        | sim      |
| 10  | Conferindo acesso (foreground/privacidade oculta)                                          | carregando           | App.tsx:471                        | sim      |
| 11  | Login / parear dispositivo                                                                 | tela                 | auth.tsx:270                       | sim      |
| 12  | Aguardando Google                                                                          | carregando           | auth.tsx:237                       | sim      |
| 13  | Login: erro / pareado (sucesso) / aviso                                                    | erro/sucesso         | auth.tsx:379,428,453               | sim      |
| 14  | Desbloquear cofre (senha/PIN)                                                              | tela                 | auth.tsx:493                       | sim      |
| 15  | Verificando integridade do cofre                                                           | carregando           | auth.tsx:505                       | sim      |
| 16  | Setup: configurar cofre / perfil inicial                                                   | tela                 | auth.tsx:610                       | sim      |
| 17  | Guardar chave de recuperação                                                               | tela/sucesso         | auth.tsx:630                       | sim      |
| 18  | Captura escopada: pausada em 2º plano                                                      | estado               | scoped-capture.tsx:50              | sim      |
| 19  | Captura escopada: abrindo microfone/gravando/finalizando/aguardando transcrição/erro/aviso | gravando/erro        | scoped-capture.tsx:77–138          | sim      |
| 20  | Shell: header (menu/voltar, título, dot conexão, mic, busca, +, bloquear)                  | shell                | workspace.tsx:610                  | sim      |
| 21  | Bottom nav (Painel/Agenda/Pacientes)                                                       | shell                | workspace.tsx:681                  | sim      |
| 22  | Drawer de navegação (grupos, busca, usuário, conexão)                                      | modal                | workspace.tsx:717                  | sim      |
| 23  | Busca global (sheet) + resultados pacientes/calculadoras/vazio/carregando                  | modal/estados        | workspace.tsx:919, MenuMatches:206 | sim      |
| 24  | Criar novo (quick create, sheet)                                                           | modal                | workspace.tsx:1058                 | sim      |
| 25  | Confirmação clínica global (ClinicalAlerts)                                                | diálogo              | clinical-alert.tsx:56              | sim      |
| 26  | Painel do dia: próximo atendimento                                                         | tela                 | daybook.tsx:120                    | sim      |
| 27  | Painel: fila do dia + filtros por status                                                   | tela/filtro          | daybook.tsx:311                    | sim      |
| 28  | Painel: fila concluída / agenda livre / filtro vazio                                       | vazio                | daybook.tsx:287,346                | sim      |
| 29  | Painel: carregando/erro (Load)                                                             | carregando/erro      | controls.tsx:22                    | sim      |
| 30  | Agenda: grade/lista, períodos, profissionais, status                                       | tela/filtros         | daybook.tsx:712                    | sim      |
| 31  | Agenda: bloqueios/feriados carregando, agenda incompleta, erro de bloqueios                | estados              | daybook.tsx:1050–1092              | sim      |
| 32  | Agenda: nenhum agendamento no período                                                      | vazio                | daybook.tsx:1096                   | sim      |
| 33  | Detalhes do agendamento                                                                    | diálogo              | daybook.tsx:1133                   | sim      |
| 34  | Novo/alterar agendamento (AppointmentForm)                                                 | diálogo/form         | daybook.tsx:1138,360               | sim      |
| 35  | Formulário: pacientes encontrados/vazio, horários disponíveis/vazio, conflito              | estados              | daybook.tsx:548–679                | sim      |
| 36  | Lista de espera: adicionar, lista, vazia                                                   | tela/vazio           | waitlist.tsx:28,170                | sim      |
| 37  | Atendimentos: lista, vazio, carregando/erro                                                | tela/estados         | daybook.tsx:1157                   | sim      |
| 38  | Pacientes: busca, ordenação, grupos (chips)                                                | tela/filtros         | directory.tsx:134                  | sim      |
| 39  | Pacientes: lista, vazio, paginação 25/página                                               | tela/vazio           | directory.tsx:392                  | sim      |
| 40  | Pacientes: acesso indisponível                                                             | sem-permissão        | directory.tsx:212                  | sim      |
| 41  | Novo paciente                                                                              | diálogo/form         | directory.tsx:234                  | sim      |
| 42  | Novo/editar grupo (nome, descrição, cor) + erro                                            | diálogo              | directory.tsx:350                  | sim      |
| 43  | Pendências: filtros, busca, lista, vazio                                                   | tela/estados         | operations.tsx:98,273              | sim      |
| 44  | Nova pendência                                                                             | diálogo/form         | operations.tsx:171                 | sim      |
| 45  | Auditoria: eventos, vazio, acesso restrito                                                 | tela/vazio/permissão | operations.tsx:283,347             | sim      |
| 46  | Notificações: não lidos/lidos, marcar lido/todos, vazio                                    | tela/estados         | operations.tsx:355                 | sim      |
| 47  | SelectField: fechado / diálogo de opções                                                   | diálogo              | ui.tsx:385                         | sim      |
| 48  | Dialog genérico (fechar, teclado)                                                          | diálogo              | ui.tsx:297                         | sim      |
| 49  | Save: pendente ("Aguarde…"), erro, confirmação                                             | estados              | controls.tsx:53                    | sim      |
| 50  | Sem permissão de escrita (ações ocultas por papel)                                         | permissão            | daybook.tsx:125, workspace.tsx:603 | sim      |

\* Estado 3 depende de módulo nativo/permissão do Android; auditado só o ponto
de entrada no código JS.

**Total F1: 50 estados.**

## Achados

### F-01 — SelectField abre Dialog dentro de Dialog (modal aninhado sistêmico)

- **Tela/estado:** Novo agendamento, Novo paciente, Nova pendência (34, 41, 44, 47)
- **Regra:** #3 · **Severidade:** alta · **Esforço:** M
- **Evidência:** `ui.tsx:423` `<Dialog title={label} onClose={() => setVisible(false)}>` dentro de `SelectField`; usado dentro de diálogo em `operations.tsx:171` `<Dialog title="Nova pendência"` + `operations.tsx:174` `<SelectField label="Área"`, idem `directory.tsx:234`+`260`, `daybook.tsx:1138`+`590`.
- **Por que viola:** dois `Modal` empilhados; voltar/Esc fecha camada ambígua, formulário some atrás do seletor.
- **Correção:** SelectField vira lista inline expansível dentro do diálogo (ou bottom sheet único substituindo conteúdo); nunca segundo Modal.

### F-02 — Confirmação global empilha sobre qualquer diálogo aberto

- **Tela/estado:** qualquer Save com `confirm` dentro de diálogo (25, 49)
- **Regra:** #3 · **Severidade:** alta · **Esforço:** M
- **Evidência:** `clinical-alert.tsx:56` `<Dialog title={confirmation.title}` renderizado na raiz sobre `{children}`; `controls.tsx:95` `showAlert(label, confirm, [...])`.
- **Por que viola:** confirmação é terceiro estado visual sobre formulário em modal; contexto do que será confirmado fica escondido.
- **Correção:** confirmação como estado do próprio diálogo (substitui conteúdo, voltar restaura) ou inline no botão (toque de novo para confirmar ação destrutiva nomeada).

### F-03 — Nenhum skeleton; Load é spinner + "Carregando…" e conteúdo salta

- **Tela/estado:** todas as listas (29 e demais Load)
- **Regra:** #10 + #7 · **Severidade:** alta · **Esforço:** M
- **Evidência:** `controls.tsx:30` `<ActivityIcon kind="load" size={22}` + `controls.tsx:34` `Carregando…`; `grep -ri skeleton apps/android/src` = 0 ocorrências; 44 usos de `<Load`.
- **Por que viola:** formato do conteúdo é conhecido (linhas de agenda/pacientes), mas espera é genérica e a lista entra empurrando o layout.
- **Correção:** um skeleton de linha reutilizável (mesmas dimensões da `Row`/card) no `Load` para listas; manter erro/vazio distintos (já são).

### F-04 — Badge de status em toda linha da agenda/painel, até 3 por card

- **Tela/estado:** Painel do dia, Agenda (26, 27, 30)
- **Regra:** #6 · **Severidade:** alta · **Esforço:** P
- **Evidência:** `daybook.tsx:193` `<Badge tone="blue">Próximo</Badge>`, `daybook.tsx:194` `Atrasado`, `daybook.tsx:195` `<Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>` incondicional; `daybook.tsx:860` `Telemedicina` + `861` status + `863` conflito.
- **Por que viola:** estado normal (agendado) ganha selo colorido em 100% das linhas; "Próximo" ainda duplica seção "Próximo atendimento" e o fundo tintado do card. Exceção (atrasado/conflito) compete com selo decorativo.
- **Correção:** status normal vira texto ou some; manter selo só para Atrasado/conflito Google; remover badge "Próximo" (seção + destaque já dizem).

### F-05 — Avatar com cor por hash do nome; badge de grupo colorido por categoria

- **Tela/estado:** todas as listas com avatar; Pacientes (38, 39)
- **Regra:** #1 · **Severidade:** média · **Esforço:** P
- **Evidência:** `ui.tsx:118` `const tones = [primaryTint, accentSurface, infoSurface, successSurface]` + `ui.tsx:124` `tones[hash % tones.length]`; `directory.tsx:414` badge de grupo com `tone` por `g.color` (blue/rose/amber/sage), um por grupo, empilhados.
- **Por que viola:** cor sem significado operacional (hash do nome) e arco-íris de categorias; usuário tenta decodificar. Grupo já está escrito no badge.
- **Correção:** avatar em tom neutro único; badge de grupo em tom slate único (ou texto simples), cor só se virar alerta consistente.

### F-06 — Título duplicado: header do shell + título da tela, todo dia

- **Tela/estado:** shell + todas as telas (20)
- **Regra:** #5 + #2 · **Severidade:** média · **Esforço:** M
- **Evidência:** `workspace.tsx:637` `{routeTitles[route.name]}` no header e, na mesma tela, `daybook.tsx:923` `title="Agenda"` / `operations.tsx:119` `title="Pendências"` via `Screen`/`PageHeader` (`ui.tsx:290`).
- **Por que viola:** duas linhas de título para a mesma tela em viewport mobile; subtítulo ainda repete o óbvio (F-07).
- **Correção:** um título só — header do shell carrega título+ação, `Screen` sem PageHeader nas rotas principais; ou header só com navegação/ações.

### F-07 — Subtítulos e descrições que repetem o título

- **Tela/estado:** Agenda, Atendimentos, Pendências, Auditoria, Notificações, Painel (26, 30, 37, 43–46)
- **Regra:** #2 · **Severidade:** média · **Esforço:** P
- **Evidência:** `daybook.tsx:924` `subtitle="Consultas agendadas, disponibilidade e lista de espera."`; `daybook.tsx:140` `Hoje · próximo atendimento e fila do dia · …`; `daybook.tsx:256` `description="Inicie ou retome a consulta."`; `workspace.tsx:330` `subtitle="Avisos clínicos e operacionais da clínica."`.
- **Por que viola:** nenhuma decisão muda com essas frases; cobram leitura em toda abertura de tela.
- **Correção:** apagar subtítulos de tela e descrições de seção que parafraseiam o título; manter só dado (data de hoje) sem a frase em volta.

### F-08 — Header com até 6 alvos + drawer + bottom nav duplicando navegação

- **Tela/estado:** shell (20–24)
- **Regra:** #5 · **Severidade:** média · **Esforço:** M
- **Evidência:** `workspace.tsx:649` mic, `655` busca, `663` criar (`size={34}`), `672` bloquear, além de menu/voltar e dot de conexão; bottom nav `workspace.tsx:681` (3 abas) + drawer com todos os destinos `workspace.tsx:717`.
- **Por que viola:** densidade de chrome replicada da web; bloquear sessão e busca global competem com a tarefa em toda tela; duas navegações para os mesmos destinos principais.
- **Correção:** header enxuto (voltar/menu, título, 1 ação contextual); bloquear/busca/criar migram para drawer ou ação da tela; manter bottom nav como navegação primária.

### F-09 — Alvos de toque abaixo de ~40dp nas primitivas de filtro/aba

- **Tela/estado:** filtros do painel/agenda/pacientes/pendências, abas (27, 30, 38, 43)
- **Regra:** #8 · **Severidade:** alta · **Esforço:** P
- **Evidência:** `ui.tsx` estilos: `chip: { minHeight: 32 }`, `segmentedItem: { minHeight: 36 }`, `tabItem: { minHeight: 38 }`, `selectInput: { minHeight: 40 }`, `searchClear: { padding: 4 }`; botão `+` do header `workspace.tsx:663` `size={34}` (hitSlop compensa p/ 44, mas vizinhos a 44dp encostam).
- **Por que viola:** chips de filtro são tocados entre atendimentos, com pressa; 32dp erra fácil. Botões `Action`/`IconButton` já são 44dp — inconsistência nas primitivas mais tocadas.
- **Correção:** minHeight 44 em FilterChip/SegmentedControl/TabBar/SelectField; limpar busca com área 44.

### F-10 — Card do painel: linha clicável + 2 botões, um duplicando o destino do card

- **Tela/estado:** Painel do dia (26, 27)
- **Regra:** #5 + #8 · **Severidade:** média · **Esforço:** P
- **Evidência:** card `Pressable` abre prontuário (`daybook.tsx:163`); dentro, botão `Prontuário` (`daybook.tsx:240`) abre o mesmo destino; botão `Atender`/`Retomar` ao lado.
- **Por que viola:** dois alvos para o mesmo lugar e alvo aninhado dentro de alvo; usuário não sabe se tocar no card atende ou só abre.
- **Correção:** card inteiro = abrir prontuário; única ação inline = "Atender"/"Retomar consulta" (verbo+objeto); remover botão Prontuário.

### F-11 — Pendências: 2–3 badges por item + 3 botões por card

- **Tela/estado:** Pendências (43)
- **Regra:** #6 + #5 · **Severidade:** média · **Esforço:** P
- **Evidência:** `operations.tsx:212` badge de prioridade, `215` badge slate de área, `218` `Concluída`; ações `Abrir prontuário`/`Concluir`/`Lixeira` (`operations.tsx:233,245,257`).
- **Por que viola:** prioridade normal e área viram selo em toda linha; card vira painel de controle.
- **Correção:** área e prioridade normal em texto; selo só para prioridade alta/atrasada; ações secundárias em menu ou no detalhe.

### F-12 — Auditoria: badge de tipo em todo evento + ID cru

- **Tela/estado:** Auditoria (45)
- **Regra:** #6 + #4 · **Severidade:** baixa · **Esforço:** P
- **Evidência:** `operations.tsx:331` `<Badge tone="slate">{entityTypeLabels[e.entityType] ?? e.entityType}</Badge>`; estilo `auditEntityId: { fontFamily: "monospace" }` exibindo ID da entidade.
- **Por que viola:** selo em 100% das linhas não destaca nada; ID cru é ruído para leitura operacional (pode ficar no detalhe).
- **Correção:** tipo em texto simples; ID só ao tocar/expandir o evento.

### F-13 — Paginação Anterior/Próxima em lista mobile de pacientes

- **Tela/estado:** Pacientes (39)
- **Regra:** #9 · **Severidade:** média · **Esforço:** M
- **Evidência:** `directory.tsx:437` `totalLocal > 25`, botões `Anterior`/`Próxima` (`directory.tsx:443,455`) com contador `1–25 de N`.
- **Por que viola:** padrão de tabela web transplantado; apps reais mobile usam rolagem contínua/busca. Trocar de página perde posição e contexto.
- **Correção:** carregamento incremental ao rolar (ou lista virtualizada) mantendo busca/filtros; contador sai.

### F-14 — Copy genérico em confirmação e pendente

- **Tela/estado:** Save/confirmações (25, 49)
- **Regra:** #4 · **Severidade:** média · **Esforço:** P
- **Evidência:** `controls.tsx:97` `{ text: "Confirmar", onPress: submit }`; `controls.tsx:85` `label={mutation.isPending ? "Aguarde…" : label}`; `clinical-alert.tsx:61` `label={button.text ?? "OK"}`.
- **Por que viola:** botão de confirmação não repete a ação (excluir? revogar? bloquear?); pendente apaga o verbo do que está acontecendo.
- **Correção:** confirmação repete a ação ("Excluir pendência", "Revogar acesso"); pendente vira gerúndio da ação ("Excluindo…", "Salvando…").

### F-15 — Notificações: card não clicável, só botão "Marcar como lido"

- **Tela/estado:** Notificações (46)
- **Regra:** #8 · **Severidade:** baixa · **Esforço:** P
- **Evidência:** `operations.tsx:393` card é `View` (`alertCard`), única ação é `Save label="Marcar como lido"` (`operations.tsx:415`); título "Avisos (N não lidos)" dentro de tela já intitulada Notificações.
- **Por que viola:** se o aviso leva a algum lugar, o alvo deveria ser o card; se não leva, botão por item é burocracia — marcar lido ao ver/resolver.
- **Correção:** tocar no card abre o destino e marca lido; manter "Marcar todos como lidos" no topo.

## Conformidades

1. **Botões e ícone-botões com alvo de 44dp** — `ui.tsx` `sizeSpec sm/md: minHeight 44`, `IconButton size = 44` com `hitSlop` compensando tamanhos menores (`ui.tsx:722`).
2. **Linha inteira clicável na `Row`** — `controls.tsx:185` `ScalePressable` cobrindo a linha, `minHeight: 48`, chevron como pista (`controls.tsx:172`).
3. **Vazio ≠ carregando ≠ erro** — `Load` separa pendente/erro com "Tentar novamente" (`controls.tsx:30–48`); vazios só após resposta (`directory.tsx:397`, `daybook.tsx:346`). Sem flash de vazio nesta frente.
4. **Offline explícito e acionável** — gate "Conexão interrompida" com Reconectar/rota alternativa/Trocar servidor (`App.tsx:410–455`), sem fingir modo offline.
5. **Copy literal nas portas de entrada** — "Escanear QR Code", "Conectar à clínica", "Trocar servidor", "Guardar chave" com consequência explícita (`auth.tsx:631`).

## Não verificável só pelo código

- Renderização real (fontScale, largura <360, tema escuro) e contraste dos tokens.
- Comportamento do botão voltar com dois Modals empilhados (F-01/02) em aparelho.
- Permissão de câmera/QR e telas nativas (`QrScanner.kt`) fora de `src/`.
- Frequência real de badges/grupos por paciente (depende de dados da clínica).
- Layout shift medido (CLS) — inferido da ausência de skeleton/espaço reservado.

---

# F2 — Auditoria de UI: prontuário e consulta (Android)

- **Snapshot:** `dev` commit `bad2f74` em `~/workspace/pluma-ui-auditoria/repo`
- **Escopo:** `apps/android/src/screens/patients/` (30 arquivos listados na tarefa; `directory.tsx` fora do escopo, citado só quando importado) + primitivas em `apps/android/src/ui.tsx` e `clinical-alert.tsx` quando relevantes. Somente leitura; nenhum código alterado.
- **Régua:** guia de 10 regras (`guia-ui-unslop.md`), lido inteiro. Segurança clínica vence estética: alerta de alergia/crítico e confirmação de irreversível/assinatura são exceções legítimas e **não** foram contados como violação.
- **Método:** leitura do código real (JSX, estados condicionais, estilos das primitivas). Sem renderização em aparelho — ver §5 para o que isso não verifica.
- **Números da frente:** ~13 mil linhas nos arquivos do escopo; 88 usos de `<Section>` (card), 268 `<Action>`, apenas 7 com `loading=`, 0 skeleton, 0 `ActivityIndicator`, 11 `<Badge>`, 13 `<Banner>`, 13 `<Dialog>`, 26 `<SelectField>`.

**Resumo executivo.** O problema central não é cor decorativa solta — é **densidade por empilhamento de cards** (#5) combinada com **ausência de um padrão de carregamento** (#10: texto "Carregando…" em vez de skeleton, e várias listas sem estado de carregamento/vazio algum) e **modal sobre modal sistêmico** (#3: `SelectField` é um `Dialog`, então todo select dentro de um diálogo empilha um segundo modal; a confirmação global `useClinicalAlert` também é um `Dialog` e empilha sobre o editor de bloco). No cabeçalho do prontuário, a regra #6 está invertida: quatro badges coloridos permanentes, inclusive para "sem registro", enquanto resultado laboratorial fora da referência não ganha destaque nenhum. Alvos de toque das primitivas de filtro/aba/seleção ficam abaixo de ~40dp (#8), e nenhuma lista da frente tem linha inteira clicável — tudo é card + botão "Abrir…".

---

## 1. Inventário de estados auditados

Convenção: cada linha é um estado implementado no código (tela/aba × diálogo × carregando/vazio/erro/sucesso/sem-permissão/offline/gravando/processando). "Ausente" = o código não implementa o estado (também auditado, e vira achado quando relevante).

| #    | Estado                                                                                                                            | Arquivo                                   | Auditado |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------- |
| E01  | Prontuário sem permissão de leitura ("Acesso indisponível.")                                                                      | chart.tsx                                 | sim      |
| E02  | Prontuário carregando paciente                                                                                                    | chart.tsx                                 | sim      |
| E03  | Prontuário erro ao carregar paciente + "Tentar novamente"                                                                         | chart.tsx                                 | sim      |
| E04  | Cabeçalho do paciente (avatar, nome, nascimento/CPF/telefone, idade, "Em atendimento")                                            | chart.tsx                                 | sim      |
| E05  | Cabeçalho ações (Atender/Retomar, Agendar retorno, Imprimir/PDF, Exportar) e variante sem escrita                                 | chart.tsx                                 | sim      |
| E06  | Banner de observações do paciente (`patient.notes`, tom warning)                                                                  | chart.tsx                                 | sim      |
| E07  | Segurança do cabeçalho: carregando                                                                                                | chart.tsx                                 | sim      |
| E08  | Segurança do cabeçalho: erro ("Não prescreva até recarregar")                                                                     | chart.tsx                                 | sim      |
| E09  | Segurança do cabeçalho: 4 badges (Alergias/Alertas/Problemas/Medicamentos) + "Adicionar segurança"                                | chart.tsx                                 | sim      |
| E10  | Diálogo "Agendar retorno" (AppointmentForm)                                                                                       | chart.tsx                                 | sim      |
| E11  | Diálogo "Exportar dados do paciente" (ver E118–E120)                                                                              | chart.tsx/exports.tsx                     | sim      |
| E12  | Diálogo "Adicionar segurança" (SafetyPanel em modal)                                                                              | chart.tsx/overview.tsx                    | sim      |
| E13  | Barra de 9 abas (Resumo…Cadastro), rolagem horizontal                                                                             | chart.tsx                                 | sim      |
| E14  | Aviso de rascunho privado interrompido acima das abas                                                                             | chart.tsx/private-form.tsx                | sim      |
| E15  | Contexto do atendimento: carregando                                                                                               | chart.tsx                                 | sim      |
| E16  | Contexto do atendimento: erro + "Recarregar atendimentos"                                                                         | chart.tsx                                 | sim      |
| E17  | Aba Resumo (OverviewPanel: resumo+vitais+segurança+labs empilhados)                                                               | overview.tsx                              | sim      |
| E18  | Resumo clínico: carregando / erro                                                                                                 | overview.tsx                              | sim      |
| E19  | Resumo clínico: editor (5 campos multilinha) + busca CID + resultados                                                             | overview.tsx                              | sim      |
| E20  | Resumo clínico: conflito de versão (stale) com comparar/descartar                                                                 | overview.tsx                              | sim      |
| E21  | Resumo clínico: salvando/erro de salvar; sucesso sem mensagem                                                                     | overview.tsx                              | sim      |
| E22  | Sinais vitais: tendência recolhida (botão) / expandida (gráfico)                                                                  | overview.tsx/clinical-trends.tsx          | sim      |
| E23  | Sinais vitais: lista de aferições (5 + "Mostrar mais") / erro; carregando ausente                                                 | overview.tsx                              | sim      |
| E24  | Sinais vitais: formulário de nova aferição (PA + 6 campos + observações)                                                          | overview.tsx                              | sim      |
| E25  | Sinais vitais: retificar aferição (form inline) / versão desatualizada / erro                                                     | vital-correction.tsx                      | sim      |
| E26  | Segurança clínica: carregando / erro                                                                                              | overview.tsx                              | sim      |
| E27  | Segurança clínica: cartões de revisão por categoria (relato + itens ativos + ação)                                                | overview.tsx                              | sim      |
| E28  | Segurança clínica: lista de itens (Ativo/Resolvido/Inativo, Editar, Resolver/Reativar)                                            | overview.tsx                              | sim      |
| E29  | Segurança clínica: formulário criar/editar (tipo, descrição, detalhes) + stale                                                    | overview.tsx                              | sim      |
| E30  | Segurança clínica: resolver/reativar com motivo                                                                                   | overview.tsx                              | sim      |
| E31  | Labs: tendência recolhida/expandida; lista de resultados; carregando e vazio ausentes                                             | labs-panel.tsx                            | sim      |
| E32  | Labs: registrar resultado (presets de analito + campos)                                                                           | labs-panel.tsx                            | sim      |
| E33  | Labs: corrigir resultado (com motivo) / erro                                                                                      | labs-panel.tsx                            | sim      |
| E34  | Diálogo importar laudo: inicial / lendo (processando) / erro                                                                      | lab-import.tsx                            | sim      |
| E35  | Diálogo importar laudo: proposta (texto por página + resultados p/ conferência)                                                   | lab-import.tsx                            | sim      |
| E36  | Diálogo importar laudo: nenhum exame reconhecido; salvando; sucesso fecha                                                         | lab-import.tsx                            | sim      |
| E37  | Aba Linha do tempo: busca + chips de tipo                                                                                         | chart.tsx                                 | sim      |
| E38  | Linha do tempo: carregando demais registros / erro + tentar de novo                                                               | chart.tsx                                 | sim      |
| E39  | Linha do tempo: vazio ("Nenhum registro encontrado")                                                                              | chart.tsx                                 | sim      |
| E40  | Linha do tempo: lista de cards + "Mostrar mais registros"                                                                         | chart.tsx                                 | sim      |
| E41  | Aba Consulta: seletor horizontal de atendimentos                                                                                  | chart.tsx                                 | sim      |
| E42  | Consulta: nenhum atendimento selecionado + "Iniciar atendimento" / erro ao iniciar                                                | consultation.tsx                          | sim      |
| E43  | Consulta: atendimento de outro prontuário/arquivado (erro)                                                                        | chart.tsx                                 | sim      |
| E44  | Consulta em andamento: carregando rascunho pessoal / erro + retry                                                                 | consultation.tsx                          | sim      |
| E45  | Sub-aba Evolução: card de gravação (abrir captura, microfone sincronizado, configurar transcrição)                                | consultation.tsx/remote-mic-bar.tsx       | sim      |
| E46  | Microfone sincronizado: conectado pronto / preparando / gravando c/ tempo e medidor / finalizando                                 | remote-mic-bar.tsx/voice-meter.tsx        | sim      |
| E47  | Evolução: "Uso de IA" (select de escolha, nota de apoio, gravando avisa interrupção)                                              | consultation.tsx                          | sim      |
| E48  | Evolução: campos do atendimento (título, data, motivo, avaliação, conduta)                                                        | consultation.tsx                          | sim      |
| E49  | Evolução: revisar versão atual (conflito com prontuário)                                                                          | consultation.tsx                          | sim      |
| E50  | Evolução: 4 selects de revisão clínica (gestação, amamentação, creatinina, diálise)                                               | consultation.tsx                          | sim      |
| E51  | Evolução: ações proteger/descartar rascunho, salvar, revisar e concluir; erros                                                    | consultation.tsx                          | sim      |
| E52  | Diálogos de confirmação: descartar rascunho / concluir atendimento (alert global)                                                 | consultation.tsx/clinical-alert.tsx       | sim      |
| E53  | Evolução sem escrita (campos travados, sem ações) e desconectado (salvar desabilitado, erro de link)                              | consultation.tsx                          | sim      |
| E54  | Evolução compartilhada: vazia / lista de blocos / sem edição                                                                      | shared-note.tsx                           | sim      |
| E55  | Evolução compartilhada: barra adicionar bloco/tabela/desfazer/refazer; converter campos IA                                        | shared-note.tsx                           | sim      |
| E56  | Diálogo "Adicionar à evolução" (formato + texto)                                                                                  | shared-note.tsx                           | sim      |
| E57  | Diálogo editar bloco/tabela (formato, linhas/colunas, parágrafo, alinhamento, trechos)                                            | shared-note.tsx                           | sim      |
| E58  | Editor de trecho dentro do diálogo (formatação, link)                                                                             | shared-note.tsx                           | sim      |
| E59  | Confirmação de remoção (bloco/linha/coluna/item) sobre o diálogo de bloco                                                         | shared-note.tsx/clinical-alert.tsx        | sim      |
| E60  | Bloco alterado em outra sessão (banner no diálogo); erro de conexão ao aplicar                                                    | shared-note.tsx                           | sim      |
| E61  | Sub-aba Propostas IA: sem IA / sem escrita / aguardando sincronização                                                             | consultation.tsx                          | sim      |
| E62  | Propostas: gerando (processando) + cancelar; geração cancelada                                                                    | encounter-proposals.tsx                   | sim      |
| E63  | Propostas: configuração faltando (texto/escores/prescrições) + "Preparar IA"                                                      | encounter-proposals.tsx                   | sim      |
| E64  | Propostas: erro de leitura; pontos de áudio pendentes (botão contagem)                                                            | encounter-proposals.tsx                   | sim      |
| E65  | Diálogo de ponto de áudio: ouvir/reouvir, erro de áudio, confirmar original                                                       | audio-review.tsx                          | sim      |
| E66  | Diálogo de ponto de áudio: alternativas, editar manualmente, ignorar, anterior/próximo                                            | audio-review.tsx                          | sim      |
| E67  | Propostas: rascunho clínico (conflitos, campos pendentes, seções + inserir)                                                       | encounter-proposals.tsx                   | sim      |
| E68  | Propostas: sugerir escores / descoberta desativada / calcular sob demanda                                                         | encounter-proposals.tsx                   | sim      |
| E69  | Proposta de escore calculável (campos, resultado, aprovar c/ confirmação)                                                         | encounter-proposals.tsx                   | sim      |
| E70  | Escore parcial: carregando campos / erro / avaliação parcial / calculado p/ revisão                                               | score-completion.tsx                      | sim      |
| E71  | Propostas: sugerir prescrições; vazio ("Nenhuma proposta disponível")                                                             | encounter-proposals.tsx                   | sim      |
| E72  | Proposta de prescrição: alertas, bloqueada, itens incluir/remover + quantidade                                                    | rx-proposals.tsx                          | sim      |
| E73  | Proposta de prescrição: opções de emissão, conferir emissão, justificativa, emitida                                               | rx-proposals.tsx                          | sim      |
| E74  | Propostas durante gravação (painel retorna null)                                                                                  | encounter-proposals.tsx                   | sim      |
| E75  | Sub-aba Documentos do atendimento: lista; carregando e vazio ausentes                                                             | consultation.tsx                          | sim      |
| E76  | Documentos do atendimento: histórico de revisões expandido                                                                        | consultation.tsx/revision-history.tsx     | sim      |
| E77  | Documentos do atendimento: novo (5 finalidades) / editar / adendo                                                                 | consultation.tsx/purpose-fields.tsx       | sim      |
| E78  | Diálogo "Revisar conteúdo e emissão" (alertas, ack, motivo, bloqueado, erro)                                                      | purpose-review.tsx/document-review-ui.tsx | sim      |
| E79  | Consulta concluída: entrega de documentos (carregando/erro/vazio/lista)                                                           | consultation.tsx                          | sim      |
| E80  | Consulta concluída: rascunhos privados fechados (recolhido/carregando/erro/vazio/lista)                                           | closed-private-drafts.tsx                 | sim      |
| E81  | Consulta concluída: certificação (assinada, salvar PDF c/ confirmação, assinar)                                                   | consultation.tsx/signing.tsx              | sim      |
| E82  | Consulta concluída: resumo somente leitura + reabrir com auditoria (motivo)                                                       | consultation.tsx                          | sim      |
| E83  | Aba Receitas: carregando / erro / lista; vazio ausente                                                                            | emissions.tsx                             | sim      |
| E84  | Biblioteca de prescrições: recolhida / aberta (2 buscas + cenário + especialidade)                                                | rx-library.tsx                            | sim      |
| E85  | Biblioteca: carregando acervo / erro / nenhum protocolo / detalhe do protocolo                                                    | rx-library.tsx                            | sim      |
| E86  | Biblioteca: itens de auditoria; conferência pediátrica (peso, cálculo, bloqueado)                                                 | rx-library.tsx                            | sim      |
| E87  | Receita: nova/editar/duplicar (medicamentos, catálogo, observações, motivo fora de atendimento)                                   | emissions.tsx                             | sim      |
| E88  | Receita: opções de emissão (modalidade, timbrado, conferências)                                                                   | document-review-ui.tsx                    | sim      |
| E89  | Receita: conferir (revisão canônica, alertas, justificativa, confirmar emissão)                                                   | emissions.tsx                             | sim      |
| E90  | Receita: segurança clínica indisponível (nova desabilitada + recarregar)                                                          | emissions.tsx                             | sim      |
| E91  | Aba Exames: solicitações + LabsPanel empilhados; lista; carregando/vazio ausentes                                                 | chart.tsx/emissions.tsx                   | sim      |
| E92  | Exame: solicitar/editar/duplicar (exames, indicação, divulgação CID, mínimo necessário)                                           | emissions.tsx/purpose-fields.tsx          | sim      |
| E93  | Aba Atestados: lista; carregando/vazio ausentes; novo/editar por tipo                                                             | emissions.tsx/purpose-fields.tsx          | sim      |
| E94  | Aba Documentos: carregando / erro + retry / vazio / lista                                                                         | documents.tsx                             | sim      |
| E95  | Diálogo anexar documento: escolher arquivo, lendo, seleção cancelada, erro                                                        | documents.tsx                             | sim      |
| E96  | Diálogo anexar documento: formulário (título, tipo, resultado, observações), salvando                                             | documents.tsx                             | sim      |
| E97  | Diálogo salvar cópia: aviso sem criptografia, ack, abrir depois, salvando                                                         | documents.tsx                             | sim      |
| E98  | Diálogo salvar cópia: sucesso / par PDF+P7S incompleto / cancelado / erro                                                         | documents.tsx                             | sim      |
| E99  | Aba Revisões: chips de alvo (todos os registros) / erro de alvos                                                                  | chart.tsx                                 | sim      |
| E100 | Revisões: carregando / erro / vazio / lista; expandida antes/depois                                                               | chart.tsx/revision-history.tsx            | sim      |
| E101 | Aba Cadastro: dados cadastrais (editável/somente leitura)                                                                         | chart.tsx/directory.tsx                   | sim      |
| E102 | Cadastro: grupos (switches; erro; carregando e vazio ausentes)                                                                    | chart.tsx                                 | sim      |
| E103 | Cadastro: perfil ampliado carregando ausente / erro / formulário (7 campos)                                                       | chart.tsx/extended-profile.tsx            | sim      |
| E104 | Perfil ampliado: coleções (telefones/acompanhantes/vacinas/metas) vazias, recolhidas, expandidas                                  | extended-profile.tsx                      | sim      |
| E105 | Perfil ampliado: stale (banner), salvar, arquivar (motivo), restaurar, sucesso (banner)                                           | extended-profile.tsx                      | sim      |
| E106 | Diálogo revisar alterações do perfil (antes/depois, confirmar, salvando, stale)                                                   | extended-profile.tsx                      | sim      |
| E107 | Captura móvel: verificando acesso / sem permissão / sem IA / atendimento encerrado                                                | capture.tsx                               | sim      |
| E108 | Captura: aguardando conexão / conectado / acesso encerrado (badge)                                                                | capture.tsx                               | sim      |
| E109 | Captura: abrindo microfone / gravando / finalizando / erro / warning                                                              | capture.tsx                               | sim      |
| E110 | Captura: transcrição não configurada; transcrição vazia/turnos/interims/atribuir papel                                            | capture.tsx                               | sim      |
| E111 | Microfone: sem permissão; erro ao verificar consultas + retry                                                                     | microphone.tsx                            | sim      |
| E112 | Microfone: verificando consultas; aguardando consulta aberta (vazio)                                                              | microphone.tsx                            | sim      |
| E113 | Microfone: consulta vinculada pronta/conectando/sem transcrição configurada                                                       | microphone.tsx                            | sim      |
| E114 | Microfone: abrindo/gravando/finalizando; outro dispositivo gravando; troca pendente                                               | microphone.tsx                            | sim      |
| E115 | Microfone: medidor de voz, silêncio ≥8s (banner), warning/erro, telas acompanhando                                                | microphone.tsx/voice-meter.tsx            | sim      |
| E116 | Microfone: últimas falas (vazio, gravando aguardando, lista, expandida)                                                           | microphone.tsx                            | sim      |
| E117 | Microfone: lista de consultas em andamento (conectada/aberta/selecionável)                                                        | microphone.tsx                            | sim      |
| E118 | Exportar: conteúdo, aviso, finalidade, ack, digitar confirmação                                                                   | exports.tsx                               | sim      |
| E119 | Exportar: preparando (loading no botão) / erro                                                                                    | exports.tsx                               | sim      |
| E120 | Exportar: sucesso / destino cancelado (feedback inline)                                                                           | exports.tsx                               | sim      |
| E121 | Impressão formal: sem acesso; conferindo revisão; erro bloqueia entrega + retry                                                   | printing.tsx                              | sim      |
| E122 | Impressão: bloqueado/não dispensável; prévia eletrônica sem validade                                                              | printing.tsx                              | sim      |
| E123 | Impressão em papel: prévia, confirmação, imprimindo, erro                                                                         | printing.tsx                              | sim      |
| E124 | Original assinado/histórico: salvar (confirmação), par incompleto, erro                                                           | printing.tsx                              | sim      |
| E125 | Resumo do prontuário p/ impressão: carregando / erro / prévia / imprimindo                                                        | printing.tsx                              | sim      |
| E126 | Assinatura: sem provedor disponível / escolher provedor / CPF / vincular certificado                                              | signing.tsx                               | sim      |
| E127 | Assinatura: preparar, salvar e abrir PDF de revisão, PDF externo                                                                  | signing.tsx                               | sim      |
| E128 | Assinatura: autorização redirect (abrir oficial + credencial) / QR aguardando/autorizado/negado                                   | signing.tsx                               | sim      |
| E129 | Assinatura: cancelar, resultado assinado, erro + reiniciar                                                                        | signing.tsx                               | sim      |
| E130 | Provedor externo de receita: confirmar envio, enviar rascunho, consultar status, notice/erro                                      | signing.tsx                               | sim      |
| E131 | Tendências expandidas: comparar medições; conferir valores (tabela); legenda séries                                               | clinical-trends.tsx                       | sim      |
| E132 | Avisos de rascunho privado: recuperando / fora de atendimento / pendente / confirmado / conflito / erro                           | private-form.tsx                          | sim      |
| E133 | Opções de emissão: modalidade, timbrado (carregando implícito/erro/stale), conferências de identidade                             | document-review-ui.tsx                    | sim      |
| E134 | Finalidades: divulgação CID, atestado (comparecimento/afastamento/acompanhamento/aptidão), encaminhamento, relatório, orientações | purpose-fields.tsx                        | sim      |

**Total: 134 estados auditados.** Offline como estado próprio quase não existe: aparece como erro de query, badge "Aguardando conexão"/"Conectando…" (captura/microfone), salvar desabilitado sem conexão (consulta) e avisos de rascunho pendente — não há banner offline global nesta frente.

---

## 2. Achados

Severidade: **alta** = atrapalha a tarefa clínica ou viola regra estrutural em toda a frente; **média** = ruído/atrito recorrente; **baixa** = localizada. Esforço P/M/G = pequeno/médio/grande.

### Alta

**F-16 — Cabeçalho: quatro badges coloridos permanentes, inclusive para "sem registro"**

- Tela/estado: prontuário, cabeçalho (E04/E09) · Regra **#6** (+#1) · Severidade **alta** · Esforço M
- Evidência: `chart.tsx:606-638` mapeia sempre `[["allergy","Alergias","red",…],["alert","Alertas","amber",…],["problem","Problemas","blue",…],["medication","Medicamentos","green",…]]` para `<Badge tone={tone}>`, com `emptyText = … : "sem registro"` (`chart.tsx:629`). Somam-se `chart.tsx:543` `<Badge tone="blue">{formatAge(patient.dateOfBirth)} anos</Badge>` e `chart.tsx:546-550` badge verde "Em atendimento".
- Por quê viola: badge é para exceção (#6); aqui o estado normal/vazio ganha selo vermelho/âmbar/azul/verde em todo paciente, então alergia real (exceção legítima, deve gritar) compete com três selos decorativos e com "Alertas: sem registro" em âmbar — cor de alerta para ausência de alerta. Idade em badge azul é metadado normal com selo.
- Correção: só renderizar categoria com item ativo; alergia/alerta ativo em destaque forte único; problemas/medicamentos como texto comum (ou uma linha "Problemas: … · Medicamentos: …"); idade como texto ao lado da data de nascimento. Manter área reservada (ver F-30).

**F-17 — `SelectField` é um modal: todo select dentro de diálogo empilha modal sobre modal**

- Tela/estado: anexar documento, exportar, adicionar segurança, adicionar/editar bloco da evolução (E12/E56/E57/E96/E118) · Regra **#3** · Severidade **alta** · Esforço M (na primitiva)
- Evidência: `ui.tsx:422-423` `{visible ? (<Dialog title={label} onClose={() => setVisible(false)}>` — e `Dialog` é `<Modal transparent …>` (`ui.tsx:319`, função `Dialog` em `ui.tsx:297`). Usos dentro de `Dialog`: `documents.tsx:100` `<Dialog title="Anexar documento"` + `documents.tsx:128` `<SelectField label="Tipo do documento"`; `exports.tsx:66` diálogo + `exports.tsx:76` `<SelectField label="Conteúdo do arquivo"`; `shared-note.tsx:670-671` `<Dialog title="Adicionar à evolução">` + `<SelectField label="Formato"`; `shared-note.tsx:398` diálogo de bloco + selects em `:426`, `:492`, `:506`; `chart.tsx:668-675` diálogo de segurança contendo `SafetyPanel`, cujo formulário tem `<SelectField label="Tipo de segurança"` (`overview.tsx:416`).
- Por quê viola: dois overlays simultâneos; voltar/Esc fecha uma camada que o usuário não percebe como camada; o formulário some atrás do seletor. É sistêmico: qualquer tela futura que combine diálogo+select herda a violação.
- Correção: `SelectField` vira lista inline expansível/combobox dentro do próprio contêiner (alternativa 1 do guia) ou, no mínimo, estado do mesmo diálogo. Como há só 2–5 opções na maioria dos casos, segmented/chips inline resolvem a maior parte.

**F-18 — Confirmação de remoção empilha um terceiro diálogo sobre o editor de bloco**

- Tela/estado: evolução compartilhada, editar bloco (E57/E59) · Regra **#3** (+#4) · Severidade **alta** · Esforço P
- Evidência: `shared-note.tsx:388-396` `confirm` chama `showAlert(label, "O conteúdo removido sairá da evolução compartilhada…", [{ text: "Cancelar",…}, { text: "Confirmar", style: "destructive", …}])` a partir de dentro do `<Dialog title="Editar bloco da evolução">` (`shared-note.tsx:398`); `useClinicalAlert` renderiza outro `<Dialog>` (`clinical-alert.tsx`, `ClinicalAlerts`). Botões: `shared-note.tsx:551` "Remover este bloco", `:454/:464` remover linha/coluna, `:483` remover item.
- Por quê viola: modal sobre modal para ação **reversível** — o próprio texto admite "Você poderá desfazer esta alteração nesta sessão" e existe Desfazer na barra (`shared-note.tsx:620`). Guia #3: reversível = executar + desfazer, sem confirmação. E o botão de confirmação é "Confirmar" genérico (#4), não repete a ação.
- Correção: remover sem confirmação e oferecer Desfazer (já existe); se mantiver confirmação, como estado do mesmo diálogo e botão "Remover bloco".

**F-19 — Consulta (Evolução): cinco painéis empilhados antes/durante a tarefa de evoluir**

- Tela/estado: aba Consulta › Evolução (E45–E55) · Regra **#5** · Severidade **alta** · Esforço G
- Evidência: `consultation.tsx:173` `<Section title="Gravação do atendimento">` (com `RemoteMicSyncCard` aninhado e 3 ações), depois `consultation.tsx:199` `<Section title="Atendimento em andamento">` contendo `consultation.tsx:200` `<Section title="Uso de IA">` aninhada, 5 campos (`encounterFields`: título, data, motivo, avaliação, conduta), 4 selects de revisão clínica (`clinicalReviewFields`), 4 ações (proteger/descartar rascunho, salvar, revisar e concluir) e, abaixo, `consultation.tsx:377` `<SharedNote …>` ("Evolução compartilhada"). Tudo isso sob cabeçalho do paciente + 9 abas + seletor de atendimentos (`chart.tsx:41`/E41).
- Por quê viola: a tarefa é evoluir o atendimento; gravação, escolha de IA, revisão clínica (gestação/diálise) e rascunho pessoal competem em pé de igualdade visual, cada um em card próprio. Dois "editores" (campos motivo/avaliação/conduta **e** evolução compartilhada) sem hierarquia clara de qual é o principal.
- Correção: um fluxo principal visível (campos ou evolução, o outro recolhido/aba); gravação como barra compacta única; "Uso de IA" e revisão clínica recolhidos após registrados (só reabrem se pendentes); proteger/descartar rascunho em menu secundário. Um CTA primário ("Salvar atendimento").

**F-20 — Aba Resumo empilha resumo + vitais + segurança + labs; labs duplicados em Exames**

- Tela/estado: aba Resumo (E17) e aba Exames (E91) · Regra **#5** · Severidade **alta** · Esforço M
- Evidência: `overview.tsx:502-522` `OverviewPanel` renderiza em sequência editor de resumo (5 campos multilinha), `<VitalsPanel>` (`overview.tsx:517`, com gráfico, até 5 cards de aferição e formulário de 8 campos sempre aberto), `<SafetyPanel>` (`:518`, cartões de revisão + lista de itens) e `<LabsPanel>` (`:519`). O mesmo `<LabsPanel>` aparece de novo em `chart.tsx:742` na aba Exames, abaixo de `<ExamsPanel>`.
- Por quê viola: "Resumo" que exige rolar por quatro painéis completos, dois deles formulários de escrita sempre abertos, não resume; e o mesmo painel em duas abas é caminho duplicado (#5). Segurança já está no cabeçalho (E09) e repetida aqui por extenso.
- Correção: Resumo = leitura rápida (problemas/alergias/medicamentos/últimos vitais e labs em texto) com edição sob demanda; formulário de vitais atrás de "Registrar aferição"; labs em um lugar só (Exames), com atalho textual no resumo.

**F-21 — Sem skeleton em lugar nenhum; várias listas sem carregando/vazio (branco ou flash de vazio)**

- Tela/estado: toda a frente (E23/E31/E75/E83/E91/E93/E102/E103/E110) · Regra **#10** (+#7) · Severidade **alta** · Esforço M
- Evidência: 0 ocorrências de skeleton/`ActivityIndicator` nos arquivos do escopo; carregamento é `<Message activity="load">Carregando…</Message>` (ex.: `chart.tsx` E02, `documents.tsx` E94). Pior: exames (`emissions.tsx:737` `<Section title="Solicitações de exames">` sem `list.isPending` nem vazio), atestados (`emissions.tsx:991`), labs (`labs-panel.tsx` sem `history.isPending`/vazio; tendência retorna `null` sem grupos, `clinical-trends.tsx` `if (!groups.length) return null;`), vitais, documentos do atendimento (`consultation.tsx` E75), grupos e perfil ampliado (`chart.tsx` E102/E103) não renderizam nada enquanto carregam — indistinguível de "vazio". Na captura, `capture.tsx:338` `<Message>Aguardando transcrição.</Message>` aparece também durante o carregamento inicial (condição não exige sucesso da query), ou seja, flash de estado vazio indevido.
- Por quê viola: #10 pede um skeleton no formato do conteúdo e vazio só após resposta; aqui há três comportamentos (texto de carregando, branco, "aguardando") para a mesma situação. Em prontuário, branco/vazio errado é risco clínico, como o guia alerta.
- Correção: um componente de skeleton de linhas reutilizado nas listas; toda lista com os três estados explícitos (carregando/vazio/erro); transcrição só mostra "aguardando" após sucesso.

**F-22 — Alvos de toque das primitivas abaixo de ~40dp: chip 32, aba 38, segmented 36, select 40**

- Tela/estado: linha do tempo, revisões, tendências, abas do prontuário/consulta (E13/E37/E99/E131) · Regra **#8** · Severidade **alta** · Esforço P (na primitiva)
- Evidência: `ui.tsx:1753` `chip: { … minHeight: 32 }` (FilterChip, usado em `chart.tsx:182`, `chart.tsx:316`, `clinical-trends.tsx:219/:429`); `ui.tsx:1712` `tabItem: { … minHeight: 38 }`; `ui.tsx:1737` `segmentedItem: { … minHeight: 36 }`; `ui.tsx:1461` `selectInput: { minHeight: 40 }` e `ui.tsx:1472` `selectOption: { minHeight: 40 }`; `ui.tsx:1689` `switchRow: { … minHeight: 42 }`. Sem `hitSlop` compensando (diferente do `IconButton`, que compensa).
- Por quê viola: uso rápido entre atendimentos, com uma mão; chip de filtro de 32dp é o alvo mais usado da linha do tempo/revisões. Guia pede ≥~40dp; Material pede 48dp.
- Correção: subir mínimos para 44–48dp nas primitivas (chip/aba/segmented/select/switch) ou `hitSlop` equivalente sem mudar o visual.

**F-23 — Nenhuma lista tem linha inteira clicável: tudo é card + botão "Abrir…"**

- Tela/estado: linha do tempo, documentos, receitas/exames/atestados, vitais, labs, segurança, revisões (E28/E40/E83/E94/E100) · Regra **#8** (+#5) · Severidade **alta** · Esforço M
- Evidência: `chart.tsx:214-232` cada registro é `<Section>` com título/texto/data e `<Action label="Abrir atendimento">` (`chart.tsx:216`) ou "Prévia de impressão"; mesmo padrão em `documents.tsx` (card + "Salvar ou abrir uma cópia"), `emissions.tsx:402-412` (card + "Abrir documento e opções de entrega" + "Editar com revisão"), `overview.tsx` vitais/segurança, `labs-panel.tsx` (card + "Corrigir resultado"). Só há 3 `Pressable` próprios em toda a frente (gráfico, checkbox de tarefa, botão do microfone); a primitiva `Row` clicável existe (`controls.tsx:150`, usada no microfone/tendências) mas não é usada nas listas do prontuário.
- Por quê viola: alvo pequeno e único no fim do card, card alto para pouca informação, dois botões do mesmo peso por item. É o exemplo literal do vídeo (#8).
- Correção: linha inteira clicável (reusar `Row`) abrindo o item; ação secundária (editar/corrigir) em menu ou dentro do detalhe; destrutiva nunca no clique padrão.

### Média

**F-24 — Card dentro de card como padrão universal (88 `<Section>`), inclusive duplicando informação**

- Tela/estado: toda a frente · Regra **#5** · Severidade **média** · Esforço M
- Evidência: `Section` é card com borda/padding (`ui.tsx:518`); itens de lista são `<Section>` dentro de `<Section>` (linha do tempo, documentos, emissões, labs, vitais). Na segurança, a mesma informação aparece duas vezes seguidas: cartões de revisão ("Itens ativos: …") e depois a lista de itens (`overview.tsx:364-407`, E27+E28). Na consulta concluída, entrega + rascunhos + certificação + resumo empilhados (E79–E82).
- Por quê viola: cada nível de card cobra padding, borda e título; a tela vira pilha de caixas e a hierarquia some. Duplicação revisão/itens é remoção pura.
- Correção: lista = linhas com divisor, sem card por item; card só para agrupar formulário; segurança em uma lista só (revisão vira linha de status da categoria).

**F-25 — Badges para estado normal em captura/microfone ("Conectado", "Conectada", "Presencial")**

- Tela/estado: captura, microfone, microfone sincronizado (E46/E108/E113/E117) · Regra **#6** · Severidade **média** · Esforço P
- Evidência: `capture.tsx:409-424` badge verde "Conectado" (estado esperado) / âmbar "Aguardando conexão" / vermelho "Acesso encerrado"; `microphone.tsx:231-241` três badges simultâneos (Sincronizado/Conectando, origem da consulta, "Presencial"/"Telemedicina"); `microphone.tsx:474-476` `<Badge tone="green">Conectada</Badge>` / `<Badge tone="blue">Aberta</Badge>` na lista; `remote-mic-bar.tsx:77-95` badge verde "Microfone conectado e pronto".
- Por quê viola: selo no estado normal treina o olho a ignorar selo; três pílulas coloridas para dizer "está tudo certo, presencial". Exceção de verdade (gravando, acesso encerrado, aguardando) perde força.
- Correção: conectado/pronto/presencial em texto comum; badge só para gravando (vermelho, legítimo), aguardando e acesso encerrado.

**F-26 — Avatar com cor por hash do nome (4 tons decorativos)**

- Tela/estado: cabeçalho do prontuário e lista do microfone (E04/E117) · Regra **#1** · Severidade **média** · Esforço P
- Evidência: `ui.tsx:117-123` `const tones = [{primaryTint…},{accentSurface…},{infoSurface…},{successSurface…}]; const tone = tones[hash % tones.length]`.
- Por quê viola: é o array de cores por índice que o guia cita como assinatura de slop; a cor não significa nada e ainda usa tons semânticos (info/sucesso) para enfeite.
- Correção: um tom neutro único para todos os avatares.

**F-27 — Avisos permanentes de rascunho privado em todos os formulários**

- Tela/estado: vitais, receitas, exames, atestados (E24/E87/E92/E93/E132) · Regra **#2** (+#7) · Severidade **média** · Esforço P
- Evidência: `private-form.tsx:178-190` renderiza conforme o estado: "Fora de atendimento: rascunho temporário apenas nesta sessão. Sair ou desconectar apaga a cópia não emitida.", "Alterações pendentes de confirmação no cofre…", e até no estado bom `private-form.tsx:189` `<Message muted>Rascunho privado confirmado no cofre.</Message>`. O aviso é injetado no topo de cada painel (`{draft.notice}` em `emissions.tsx:390/:738/:992`, `overview.tsx:205`).
- Por quê viola: texto permanente para fato que só importa na exceção (pendente/conflito/fora de atendimento). "Confirmado no cofre" é o estado normal ganhando linha própria — e empurra o formulário quando muda de estado (#7).
- Correção: silêncio no estado confirmado; aviso só em pendente/conflito/erro, em área de altura reservada ou junto ao botão salvar.

**F-28 — Jargão e dado cru na tela: JSON, UUID, "ISO 8601", "Cloud ZDR", "quadros"**

- Tela/estado: revisões, propostas de escore, labs, datas, geração IA, captura/microfone (E65–E70/E100/E109/E114) · Regra **#4** (+#2) · Severidade **média** · Esforço M
- Evidência: `revision-history.tsx:52-53` `<Message>{"Antes\n" + JSON.stringify(item.previousSnapshot, null, 2)}</Message>` (idem "Depois"), mais "Ator registrado: {actorUserId}" e "Revisão exata: {sourceHead}" (`revision-history.tsx:39-50`); `encounter-proposals.tsx:481` valor do escore via `JSON.stringify(value.value)`; `labs-panel.tsx:217` rótulo `"Data e hora da medição (ISO 8601)"`; datas como texto `AAAA-MM-DD`/`HH:MM` em `purpose-fields.tsx:177/:184`, `extended-profile.tsx:133`, `consultation.tsx` (campo "Data (AAAA-MM-DD)"); `encounter-proposals.tsx:265` "Gerando proposta… Cloud ZDR segue a política de proteção configurada e autorizada."; `capture.tsx:435` "`{elapsed} segundos · {queued} quadros pendentes`" e `microphone.tsx:307` "`{acked} quadros confirmados · {queued} na fila`".
- Por quê viola: copy de trabalho tem de ser literal para o médico; JSON/UUID/quadros/ZDR são vocabulário de implementação. Data digitada em formato ISO é convite a erro onde existe seletor nativo (#9 também).
- Correção: antes/depois como lista de campos alterados (rótulo: valor antigo → novo); esconder IDs (auditoria atrás de "Detalhes técnicos" recolhido); seletor de data/hora nativo com exibição dd/mm/aaaa; "Gerando proposta…" basta; tempo de gravação em mm:ss sem quadros.

**F-29 — Botões vagos e "Cancelar" que apaga rascunho sem dizer**

- Tela/estado: propostas, áudio, cabeçalho, segurança, emissões, tendências (E05/E28/E63/E66/E87/E131) · Regra **#4** · Severidade **média** · Esforço P
- Evidência: `encounter-proposals.tsx:294` `label="Preparar IA"`; `audio-review.tsx:171` `label="Ignorar"` (ignorar o quê — o ponto? a correção?); `chart.tsx:586` `label="Exportar"` sem objeto; `overview.tsx` "Editar"/"Resolver"/"Reativar" sem objeto; `clinical-trends.tsx:464/:471` "Anterior"/"Próxima"; e `emissions.tsx:565-572` (idem `:838`, `:1084`) botão `label="Cancelar"` cujo `onPress` faz `void draft.clear()` — apaga o rascunho privado, sem confirmação nem menção no rótulo.
- Por quê viola: verbo sem objeto falha no teste "o que acontece se clicar?"; no caso do Cancelar, esconde consequência destrutiva (perda do rascunho) atrás do rótulo mais inofensivo da tela.
- Correção: "Configurar IA", "Ignorar ponto de áudio", "Exportar prontuário", "Editar alergia" etc.; Cancelar de emissão vira "Descartar rascunho da receita" (com confirmação se houver conteúdo).

**F-30 — Layout shift: segurança, avisos e painéis que aparecem empurrando o conteúdo**

- Tela/estado: cabeçalho, consulta, captura, microfone (E07–E09/E14/E45/E108/E112–E115) · Regra **#7** · Severidade **média** · Esforço M
- Evidência: cabeçalho troca `chart.tsx:594` "Carregando informações de segurança…" (1 linha) pela fileira de 4 badges + botão (várias linhas), empurrando abas e conteúdo; `patient.notes` e aviso de rascunho interrompido (`chart.tsx:683`) entram acima das abas sem espaço reservado; `RemoteMicSyncCard` retorna `null` até haver microfone e então aparece dentro do card de gravação empurrando o editor; na captura, evolução e transcrição só montam quando `visible && client` (conectado), empurrando a tela; no microfone, `microphone.tsx:184` `hideHeader={inProgress.length > 0 || Boolean(boundEncounter)}` faz o cabeçalho sumir quando os dados chegam, e o banner de silêncio (`voice-meter.tsx:79`) aparece abaixo do medidor empurrando ações.
- Por quê viola: CTA e texto mudam de lugar depois do primeiro paint, inclusive no momento em que o médico vai tocar. Alerta de alergia é justamente o que o guia manda reservar área.
- Correção: altura reservada para a faixa de segurança do cabeçalho e para avisos; skeleton no formato final (F-21); microfone sincronizado em área fixa ou sobreposto; cabeçalho do microfone estável (não some).

**F-31 — Propostas IA: três geradores + seletor sempre visíveis, mesmo sem proposta**

- Tela/estado: sub-aba Propostas IA (E62–E73) · Regra **#5** · Severidade **média** · Esforço M
- Evidência: um único `<Section title="Propostas clínicas">` (`encounter-proposals.tsx:261`) empilha "Gerar rascunho clínico" (`:333`), seções do rascunho, "Sugerir escores" (`:409`), select "Calcular sob demanda" + "Calcular com IA", cards de escore (cada um com "Não sugerir esta calculadora automaticamente", aprovar e "Abrir calculadora completa") e "Sugerir prescrições" (`:530`) + propostas de prescrição com opções de emissão completas.
- Por quê viola: três tarefas distintas (redigir, escore, prescrição) num painel só, todas com CTA do mesmo peso; gerador aparece mesmo quando já há proposta para revisar — a tarefa do momento é revisar, não gerar de novo.
- Correção: sub-seções recolhíveis ou uma tarefa por vez; gerador vira ação secundária discreta quando já existe proposta; "não sugerir automaticamente" sai do card (vai para configurações).

**F-32 — Biblioteca de prescrições e opções de emissão pesam em toda receita**

- Tela/estado: aba Receitas (E84–E89), opções em exames/atestados/documentos (E88/E133) · Regra **#5** (+#2) · Severidade **média** · Esforço M
- Evidência: `rx-library.tsx:26-74` biblioteca dentro de "Receitas" com 2 buscas + cenário + especialidade + select de protocolo antes de qualquer resultado, e metadados de auditoria no detalhe ("Páginas do guia…", "Fármacos citados…", itens de auditoria); `document-review-ui.tsx:50` `<Section title="Modalidade da emissão">` com 3 botões de modalidade, `document-review-ui.tsx:74` `<SelectField label="Timbrado decorativo (opcional)">`, texto sobre logomarca/margem, conferência de paciente/representante/acompanhante — repetido em receita, exame, atestado, documento e proposta de prescrição.
- Por quê viola: parte é exigência legal/identidade (conferências ficam), mas timbrado decorativo, páginas do guia e auditoria são metadado sem decisão associada na hora de prescrever; 4 filtros para um acervo que se busca por nome.
- Correção: biblioteca fora do fluxo de emitir (busca única); timbrado atrás de "Mais opções"; metadados de auditoria recolhidos por padrão (já há recolher parcial — manter e estender).

**F-33 — Texto extra permanente: subtítulos que repetem o título e descrições óbvias**

- Tela/estado: captura, microfone, impressão, cadastro, tendências, finalidades (E102/E107/E111/E121/E131/E134) · Regra **#2** · Severidade **média** · Esforço P
- Evidência: `capture.tsx:394` `title="Captura móvel" subtitle="Áudio e transcrição do atendimento ativo."`; `microphone.tsx:108` título e subtítulo "Use o celular como microfone da consulta aberta." e `:186` "Abra uma consulta no computador para começar a gravar."; `printing.tsx:185` `subtitle="Revisão da modalidade e do documento original."`; `chart.tsx:391` `description="Grupo de pacientes"` em cada switch de grupo; `microphone.tsx:381` `description="Prévia compacta sincronizada com o prontuário."`; `clinical-trends.tsx:479` parágrafo "Cada ponto é uma medida registrada; valores do mesmo dia compartilham a posição horizontal. As linhas não interpolam…"; `purpose-fields.tsx:131` "O Pluma não deduz diagnóstico, código ou autorização…"; `extended-profile.tsx:421-425` descrição "Revise as alterações antes de salvar o perfil." / "Dados complementares do paciente."
- Por quê viola: nenhum desses textos muda uma decisão; vários repetem o título. O do gráfico é explicação de método permanente numa tela de leitura rápida.
- Correção: apagar subtítulos/descrições; método do gráfico atrás de "Como ler" recolhido, se tanto.

**F-34 — Processando invisível no botão: 261 de 268 ações sem indicador de loading**

- Tela/estado: salvar atendimento/resumo/vitais/labs, revisar emissão, aprovar escore etc. · Regra **#10** (exceção do botão) · Severidade **média** · Esforço P
- Evidência: só 7 usos de `loading=` em 268 `<Action>` (exportar, anexar, importar laudo, perfil). Nos demais, pendente = `disabled` com o mesmo rótulo, ex. salvar/concluir da consulta (`consultation.tsx` E51), "Revisar receita" (`emissions.tsx:552`), "Salvar resumo" (`overview.tsx` E21) — indistinguível de desabilitado por formulário inválido.
- Por quê viola: a exceção do guia para ação pontual é indicador no próprio botão ("Salvando…"); sem ele, o médico não sabe se tocou, se está salvando ou se falta preencher algo.
- Correção: `loading` + rótulo no gerúndio em toda mutação; desabilitado por validação com motivo visível junto ao botão.

**F-35 — Exceção clínica sem destaque: lab fora da referência e vital anormal em texto comum**

- Tela/estado: labs e vitais (E23/E31) · Regra **#6** (inverso) · Severidade **média** · Esforço M
- Evidência: `labs-panel.tsx:133-136` resultado é `<Message>{valor · data}</Message>` e `labs-panel.tsx:135` `<Message muted>Ref.: {referenceRange}</Message>` — referência em cinza apagado, nenhum destaque quando o valor está fora dela; vitais idem (`overview.tsx` lista "Pressão arterial: …", "IMC: …" sem marca). Enquanto isso, "sem registro" ganha badge âmbar (F-16).
- Por quê viola: cor/selo estão gastos no normal e ausentes na exceção que exige ação — exatamente o contrário do #6. Ressalva: destacar exige interpretar a faixa; onde a faixa é texto livre do OCR, o destaque seguro é "fora da referência informada" só quando comparável.
- Correção: valor fora da referência com destaque único consistente (texto forte + marca), normal em texto comum; referência legível (não muted) junto ao valor.

**F-36 — Registrar lab: ~10 botões de preset em largura total + campo livre duplicado**

- Tela/estado: labs registrar/corrigir (E32/E33) · Regra **#5** (+#8/#9) · Severidade **média** · Esforço P
- Evidência: `labs-panel.tsx:146-196` sequência de `<Action>` em largura total: `labs-panel.tsx:148` "Creatinina sérica (mg/dL)", "TFGe", analitos renais, "HbA1c (%)", "Hemoglobina (g/dL)", "TSH (mUI/L)", lipídios — seguidos dos campos livres "Analito"/"Valor"/"Unidade" que os presets apenas preenchem.
- Por quê viola: parede de botões iguais para uma escolha que é um seletor; e dois caminhos (preset ou digitar analito) sem hierarquia.
- Correção: chips em grade ou um `SelectField` "Analito" (inline, ver F-17) que preenche unidade; campo livre só como "Outro".

**F-37 — Mesmo fluxo, três padrões: conferir emissão inline, em diálogo e em tela**

- Tela/estado: receitas vs exames/atestados/documentos vs impressão/assinatura (E78/E89/E121–E129) · Regra **#9** · Severidade **média** · Esforço M
- Evidência: receita confere inline (`emissions.tsx:577` `<Section title="Conferir receita">`), exame/atestado/documento do atendimento conferem em `<Dialog title="Revisar conteúdo e emissão">` (`purpose-review.tsx:185`), proposta de prescrição confere inline de novo (`rx-proposals.tsx:279` "Conferir emissão"), e entrega/assinatura é tela própria (`printing.tsx`). Alternância (toggle) ora é `SwitchRow`, ora botão de ação com rótulo que muda ("Conferi documento com foto e CPF do paciente" ↔ "Desmarcar conferência…", `document-review-ui.tsx`), ora botão selecionado via `secondary={mode !== options.mode}`.
- Por quê viola: convenção interna inconsistente cobra reaprendizado a cada aba; toggle como botão primário/secundário não comunica estado ligado/desligado como um switch/segmented comunica.
- Correção: um padrão de revisão (diálogo ou etapa) para toda emissão; estado binário sempre switch ou segmented, nunca botão de ação.

**F-38 — Datas/horas como texto livre e seletor como modal de tela cheia**

- Tela/estado: finalidades, perfil, labs, consulta, todos os selects (E48/E104/E134) · Regra **#9** · Severidade **média** · Esforço M
- Evidência: campos "Data de comparecimento (AAAA-MM-DD)", "Entrada (HH:MM, opcional)" (`purpose-fields.tsx:177/:184`), `extended-profile.tsx:133` `helper="Deixe em branco se a data não for conhecida."` com placeholder `AAAA-MM-DD`; `SelectField` abre diálogo com lista de opções em largura total (`ui.tsx:422-445`), mesmo para 2 opções (ex.: provedor, tipo de telefone).
- Por quê viola: apps reais usam seletor de data/hora nativo e dropdown/sheet proporcional; texto ISO transfere o formato da máquina para o médico e gera erro de validação evitável.
- Correção: date/time picker nativo exibindo dd/mm/aaaa; select inline (F-17) — 2–4 opções viram segmented/chips.

**F-39 — Nove abas no mesmo nível e seletor de atendimentos duplicando a linha do tempo**

- Tela/estado: prontuário (E13/E41) · Regra **#5** · Severidade **média** · Esforço M
- Evidência: `chart.tsx:54-64` abas Resumo, Linha do tempo, Consulta, Receitas, Exames, Documentos, Atestados, Revisões, Cadastro em `TabBar` horizontal rolável; dentro de Consulta, outra fileira horizontal de botões com todos os atendimentos (E41), que também estão na Linha do tempo com "Abrir atendimento".
- Por quê viola: Revisões/Cadastro (raros) competem com Consulta/Receitas (tarefa diária) e empurram abas para fora da tela; dois caminhos para abrir o mesmo atendimento.
- Correção: abas primárias (Resumo, Consulta, Receitas, Exames, Documentos) + "Mais" (Linha do tempo, Atestados, Revisões, Cadastro) ou agrupar emissões; seletor de atendimento só quando há mais de um, em forma compacta.

**F-40 — Consulta concluída: resumo sem rótulos e quatro painéis antes do conteúdo**

- Tela/estado: consulta concluída (E79–E82) · Regra **#4** (+#5) · Severidade **média** · Esforço P
- Evidência: `consultation.tsx:849-870` `<Section title="Atendimento concluído">` com sequência de `<Message>` sem rótulo: título, motivo, avaliação, conduta, escolha de IA, "Apoio da IA: …", texto da evolução — o leitor precisa adivinhar qual linha é qual. Antes dela: entrega de documentos, rascunhos privados, certificação.
- Por quê viola: título/rótulo literal é o que permite leitura rápida de prontuário; texto corrido sem rótulo em registro concluído é onde erro de leitura custa caro.
- Correção: rótulos "Motivo:", "Avaliação:", "Conduta:", "Evolução:"; conteúdo concluído primeiro, entrega/certificação depois ou recolhidos.

**F-41 — Sucesso invisível ou inconsistente**

- Tela/estado: salvar resumo/atendimento/vitais/lab/segurança vs exportar/perfil/assinatura · Regra **#10** (+#4) · Severidade **média** · Esforço P
- Evidência: exportar tem feedback (`exports.tsx:52` "Arquivo salvo no destino escolhido."), perfil tem banner de sucesso (`extended-profile.tsx:807`), assinatura tem "PDF assinado, verificado e arquivado." (`signing.tsx:452`); já salvar resumo, atendimento, vitais, lab e segurança não mostram confirmação — o formulário apenas volta ao estado anterior (E21/E51/E24/E32/E29).
- Por quê viola: sem confirmação, o médico repete a ação ou desconfia do registro; inconsistência entre telas irmãs.
- Correção: confirmação curta e consistente (toast ou linha de status com hora) em todo salvar; some sozinha, sem empurrar layout.

### Baixa

**F-42 — Borda esquerda colorida na citação da evolução**

- Tela/estado: evolução compartilhada (E54) · Regra **#1** · Severidade **baixa** · Esforço P
- Evidência: `shared-note.tsx:252-253` `borderLeftWidth: 3, borderLeftColor: colors.primary` em blockquote.
- Por quê viola: é o elemento que o #1 nomeia; aqui tem função de citação (convenção de editor), por isso baixa — mas a cor primária do app sugere destaque/alerta onde é só citação do paciente.
- Correção: borda neutra (`colors.border`) mantendo recuo/fundo sutil.

**F-43 — Títulos e rótulos abstratos ou truncados**

- Tela/estado: captura, microfone, segurança, vitais (E09/E24/E107/E111) · Regra **#4** · Severidade **baixa** · Esforço P
- Evidência: "Captura móvel" (`capture.tsx:394`), "Função Microfone" (`microphone.tsx:108`), "Adicionar segurança" (`chart.tsx` E09; diálogo idem), "Salvar sinais" (`overview.tsx` E24), "Atender" vs "Retomar atendimento" (`chart.tsx` E05).
- Por quê viola: título deve ser o nome da coisa ("Gravação", "Microfone"); "segurança" como objeto não diz o que será adicionado (alergia? alerta?).
- Correção: "Gravar atendimento", "Microfone", "Adicionar alergia ou alerta", "Salvar sinais vitais", "Iniciar atendimento".

**F-44 — Estado vazio com ícone+caixa tracejada, sem ação para resolver**

- Tela/estado: linha do tempo, documentos, evolução (E39/E54/E94) · Regra **#2** (+#5) · Severidade **baixa** · Esforço P
- Evidência: `chart.tsx:207` `<EmptyState icon="file-text" title="Nenhum registro encontrado">Os registros do paciente aparecerão aqui.</EmptyState>` (sem botão); `documents.tsx:288` idem "Nenhum documento arquivado" + frase, com "Anexar documento" fora da caixa; primitiva `EmptyState` (`ui.tsx:1017`) é caixa tracejada com tile de ícone.
- Por quê viola: guia pede uma frase + botão que resolve; aqui há ornamento (ícone em tile) e a ação, quando existe, está fora do estado vazio.
- Correção: frase curta + ação dentro do vazio ("Anexar documento"); sem tile de ícone.

**F-45 — Revisões: chips de todos os registros do paciente como seletor**

- Tela/estado: aba Revisões (E99) · Regra **#5** (+#8) · Severidade **baixa** · Esforço P
- Evidência: `chart.tsx:310-325` um `FilterChip` (32dp, F-22) por alvo — cadastro, resumo, cada consulta, cada receita/exame/atestado/item de segurança/lab/vital — em `ActionRow` que quebra em várias linhas.
- Por quê viola: seletor que cresce sem limite com o histórico; achar um alvo vira varredura visual de pílulas.
- Correção: busca + lista (linha clicável) ou select inline agrupado por tipo.

**F-46 — Números que mudam de largura durante gravação**

- Tela/estado: captura e microfone sincronizado (E46/E109) · Regra **#7** · Severidade **baixa** · Esforço P
- Evidência: `capture.tsx:435` texto "`{elapsed} segundos · {queued} quadros pendentes`" cresce a cada segundo (sem `tabular-nums`); badge do microfone sincronizado embute o tempo no rótulo (`remote-mic-bar.tsx` "Gravando pelo computador · mm:ss"), mudando a largura da pílula. O microfone principal já usa `tabular-nums` na duração (`microphone.tsx` styles) — inconsistência.
- Por quê viola: texto que reflui durante a tarefa; menor porque não empurra CTA principal.
- Correção: mm:ss tabular em largura fixa; tirar quadros (F-28).

**F-47 — Diálogo de áudio: muitas ações do mesmo peso empilhadas**

- Tela/estado: ponto de áudio (E65/E66) · Regra **#5** · Severidade **baixa** · Esforço P
- Evidência: `audio-review.tsx:109-182` empilha Ouvir trecho, Confirmar original, uma ação por alternativa ("Trocar por …"), Editar manualmente/Salvar edição, Ignorar, Ponto anterior, Próximo ponto — todos botões em largura total, primário e secundários misturados na ordem de leitura.
- Por quê viola: decisão é uma (confirmar/trocar/editar/ignorar); navegação anterior/próximo com o mesmo peso da decisão confunde. Atenuante: é fluxo de revisão clínica, densidade menor que o resto.
- Correção: decisão agrupada; anterior/próximo como botões compactos no rodapé; "Ignorar ponto" (F-29).

---

## 3. Contagem

| Severidade | Achados          |
| ---------- | ---------------- |
| Alta       | 8 (F-16 a F-23)  |
| Média      | 18 (F-24 a F-41) |
| Baixa      | 6 (F-42 a F-47)  |
| **Total**  | **32**           |

Por regra (achado pode citar regra secundária): #5 densidade é a mais frequente (F-19, F-20, F-24, F-31, F-32, F-36, F-39, F-45, F-47), seguida de #4 copy (F-28, F-29, F-40, F-43), #10 carregamento (F-21, F-34, F-41), #3 modais (F-17, F-18), #6 badges (F-16, F-25, F-35), #8 alvo/linha (F-22, F-23), #7 shift (F-30, F-46), #2 texto (F-27, F-33, F-44), #1 cor (F-26, F-42), #9 padrão real (F-37, F-38).

Ordem sugerida de correção (guia, "Ordem de aplicação"): remoção pura primeiro — F-16, F-25, F-27, F-33, F-24 (parcial); depois primitivas — F-17/F-38 (select inline), F-22 (alvos), F-21/F-34 (skeleton + loading no botão), F-26; por último estrutura — F-19, F-20, F-23, F-39.

## 4. Conformidades (com evidência)

1. **Erro de segurança bloqueia com fato + ação, sem selo decorativo** (#4/#6, exceção clínica bem usada): `chart.tsx` E08 — "Segurança clínica indisponível. Não prescreva até recarregar os alertas." em `Banner tone="danger"`; idem receita desabilitada sem segurança verificada com "Recarregar segurança clínica" (`emissions.tsx` E90) e proposta bloqueada "Emissão bloqueada pelo motor de segurança." (`rx-proposals.tsx:210`).
2. **Confirmações de irreversível repetem a ação e mostram o conteúdo** (#3/#4, exceção legítima): concluir atendimento mostra paciente/motivo/avaliação/conduta com botão "Confirmar conclusão" (`consultation.tsx:349-361`); exportar exige digitar a confirmação e avisa sem criptografia (`exports.tsx:85-118`); assinatura exige conferir páginas antes de autorizar (`signing.tsx` E127). Nenhuma dessas é modal sobre modal — são o único diálogo do fluxo.
3. **Vazio só depois da resposta, onde implementado** (#10): linha do tempo exige `other.isSuccess` para o vazio (`chart.tsx` E39), documentos idem (E94), microfone exige `activeQuery.isSuccess && inProgress.length === 0` para "Aguardando consulta aberta" (`microphone.tsx` E112). O problema de F-21 é onde o estado falta, não onde existe.
4. **Botão principal do microfone e checkbox de tarefa com alvo generoso** (#8): botão de gravar 78×78dp (`microphone.tsx` styles `micButton`), checkbox da evolução com `hitSlop={10}` sobre indicador de 24 (`shared-note.tsx:212-220`), `Action` com `minHeight: 44` em todos os tamanhos e `IconButton` compensando para 44dp com `hitSlop` (`ui.tsx:576-767`). O déficit de F-22 é das primitivas de filtro/aba/select, não dos botões.
5. **Tendências recolhidas por padrão e biblioteca de prescrições fechada** (#5): gráfico só monta após toque em "Evolução… (n)" (`clinical-trends.tsx:64-80`), biblioteca idem (`rx-library.tsx:26-35`), rascunhos privados fechados idem (`closed-private-drafts.tsx`). É o padrão que F-19/F-20 pedem para o resto. Duração do microfone com `tabular-nums` e slot fixo de 128dp para o pulso (`microphone.tsx` styles) também é #7 bem resolvido localmente.

## 5. Estados não verificáveis só pelo código

- **Renderização real**: alturas finais com fonte ampliada (fontScale), quebra de badges longos (alergia com vários itens no cabeçalho), rolagem das 9 abas e dos chips em telas estreitas, e se o diálogo de bloco/importar laudo cabe sem rolar o rodapé para fora. O código tem alguns `stacked` por largura/fontScale nas primitivas, mas o resultado visual exige aparelho/emulador.
- **Layout shift medido** (F-30/F-46): a inferência é estrutural (conteúdo que monta depois sem reserva); magnitude e se atinge o CTA no toque exigem gravação com rede/CPU limitadas.
- **Animações**: `AnimatedEntrance`, `ScalePressable`, pulso do microfone e medidor de voz — duração, exagero e respeito a "reduzir movimento" fora do que o código declara (`useReducedMotion` existe em tendências/switch) não são julgáveis por leitura.
- **Teclado e foco**: ordem de foco em diálogos empilhados (F-17/F-18), comportamento do botão voltar do Android com dois `Modal` abertos e retorno de foco ao fechar — depende do runtime.
- **Estados dependentes de servidor/dispositivo**: QR de assinatura escaneável, redirect de autorização, impressão nativa, seletor de arquivos, permissão de microfone negada no sistema, gravação com tela apagada, sincronização realtime com outro dispositivo e propostas de IA com conteúdo real (tamanho típico das seções) — o código mostra os estados, não a experiência.
- **Frequência real**: se badges do cabeçalho costumam vir vazios, quantos itens típicos têm linha do tempo/revisões e quantas propostas a IA gera — afeta a severidade prática de F-16/F-31/F-45, mas não a existência da violação.
- **Contraste**: tons vêm de tokens do tema (`colors.*`); sem os valores resolvidos por tema claro/escuro, não auditei contraste de badge/banner/texto muted (ex.: referência de lab em muted, F-35).

---

# F3 — Auditoria de UI: MedCalc, biblioteca, assistente e configurações (Android)

- **Snapshot:** `dev` commit `bad2f74`, em `~/workspace/pluma-ui-auditoria/repo`
- **Escopo:** `apps/android/src/screens/medcalc.tsx` + `medcalc/*` (age-input, charts, fetal-details, measurement-records, plot, result-actions, result-layout, stimuli), `library.tsx`, `library-template-sections.tsx`, `assistant.tsx`, `settings.tsx` + `settings/*` (account, ai, backups, calculator-discovery, delta-sync, google-calendar, integrations, preferences, schedule, telemetry); primitivas em `apps/android/src/ui.tsx` e controles compartilhados em `screens/controls.tsx` / `clinical-alert.tsx` quando determinam o estado auditado.
- **Método:** somente leitura de código. Régua: guia de 10 regras (`guia-ui-unslop.md`). Segurança clínica vence estética: alertas, confirmações de ação irreversível e textos de consequência clínica/legal não são marcados como “texto extra” só por existirem.
- **Caminhos:** relativos a `apps/android/src/` salvo indicação contrária. Trechos citados são exatos e curtos.
- **Severidade:** alta = atrapalha a tarefa principal, esconde exceção, quebra alvo/modal ou expõe dado ilegível; média = ruído/densidade/custo de leitura recorrente; baixa = polimento localizado. **Esforço:** P = primitiva/rótulo, M = uma tela/componente, G = várias telas ou fluxo.

## 1. Estados enumerados e auditados

Convenção: “carregando/erro” na mesma linha quando o mesmo `Load` (`screens/controls.tsx:30-50`) implementa os dois; “sucesso” só quando há estado visual próprio (banner, rótulo trocado, lista atualizada sem confirmação não conta como estado distinto). Offline não tem tela própria em nenhuma frente: aparece como erro de query/mutação, “Offline” no probe de rotas e avisos de internet nos estímulos — registrado nas linhas correspondentes.

| #   | Estado (tela × camada × condição)                                                                                                                                                                                         | Arquivo                                                                               | Auditado |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------- |
| S01 | MedCalc hub — carregando catálogo / erro com “Tentar novamente”                                                                                                                                                           | `screens/medcalc.tsx:213`, `screens/controls.tsx:30`                                  | sim      |
| S02 | MedCalc hub — lista de instrumentos (linha inteira, categoria em texto, badge “Favorita”)                                                                                                                                 | `screens/medcalc.tsx:237`                                                             | sim      |
| S03 | MedCalc hub — vazio de busca/filtro (“Nenhuma calculadora encontrada”)                                                                                                                                                    | `screens/medcalc.tsx:232`                                                             | sim      |
| S04 | MedCalc hub — filtros: busca ao vivo + Todas/Favoritas/Recentes + categoria (diálogo do `SelectField`) + limpar filtros/recentes                                                                                          | `screens/medcalc.tsx:182`                                                             | sim      |
| S05 | MedCalc — “Sobre e privacidade” substituindo o hub (voltar ao catálogo)                                                                                                                                                   | `screens/medcalc.tsx:159`                                                             | sim      |
| S06 | MedCalc detalhe — carregando catálogo; instrumento não encontrado (erro + Voltar)                                                                                                                                         | `screens/medcalc.tsx:274`                                                             | sim      |
| S07 | MedCalc detalhe — carregando formulário / erro do formulário (`Load`)                                                                                                                                                     | `screens/medcalc.tsx:348`                                                             | sim      |
| S08 | MedCalc detalhe — cabeçalho com badges categoria/versão + favoritar/remover                                                                                                                                               | `screens/medcalc.tsx:334`                                                             | sim      |
| S09 | MedCalc formulário — banner “pronto/não pronto”, campos por tipo (número, texto, data, escolha, variante, objeto, lista de medições)                                                                                      | `screens/medcalc.tsx:443`, `screens/medcalc.tsx:766`                                  | sim      |
| S10 | MedCalc formulário — Glasgow pediátrica sem idade (respostas ocultas + aviso)                                                                                                                                             | `screens/medcalc.tsx:772`                                                             | sim      |
| S11 | MedCalc formulário — erro de validação por campo + “Revise os campos indicados”                                                                                                                                           | `screens/medcalc.tsx:577`, `screens/medcalc.tsx:801`                                  | sim      |
| S12 | MedCalc — calculando (botão “Calculando…” desabilitado); erro do motor; resultado recusado (“Revise os dados” + erros por campo)                                                                                          | `screens/medcalc.tsx:804`, `screens/medcalc.tsx:834`                                  | sim      |
| S13 | MedCalc — resultado ok: métricas, resumo, avisos, recomendações, detalhes; resultado especializado incompleto (erro)                                                                                                      | `screens/medcalc.tsx:952`                                                             | sim      |
| S14 | MedCalc resultado — alternância Editar dados/Resultado; “Dados utilizados”; editar/nova avaliação; limpar dados no formulário                                                                                             | `screens/medcalc.tsx:750`, `screens/medcalc.tsx:920`                                  | sim      |
| S15 | MedCalc resultado — copiar (sucesso “Copiado” + mensagem / erro), compartilhar (erro), diálogo “Texto do resultado”                                                                                                       | `screens/medcalc/result-actions.tsx:9`                                                | sim      |
| S16 | MedCalc — referências, propriedades verificadas, escopo não verificado, limitações clínicas (sempre abertos)                                                                                                              | `screens/medcalc.tsx:362`, `screens/medcalc.tsx:827`                                  | sim      |
| S17 | MedCalc curva — carregando (“Carregando curva…”), erro com tentar de novo, dados indisponíveis, sem pontos                                                                                                                | `screens/medcalc/charts.tsx:62`, `screens/medcalc/plot.tsx:30`                        | sim      |
| S18 | MedCalc curva — gráfico, legenda com séries ocultáveis, pontos de referência, medições registradas, notas, tabela paginada (diálogo “Curva”)                                                                              | `screens/medcalc/plot.tsx:22`, `screens/medcalc/plot.tsx:195`                         | sim      |
| S19 | MedCalc fetal — régua de percentil, seletor “Medida em foco” (diálogo), fora da faixa; sem resultado = nada renderizado                                                                                                   | `screens/medcalc/fetal-details.tsx:13`                                                | sim      |
| S20 | MedCalc bilirrubina — registro de medições: registrar/registrada, lista editar/remover, diálogo “Medição de acompanhamento”, erro de BST anterior à triagem                                                               | `screens/medcalc/measurement-records.tsx:9`                                           | sim      |
| S21 | MedCalc diálogo idade bilirrubina — dias/horas ou nascimento/coleta, erros, idade calculada, usar agora                                                                                                                   | `screens/medcalc/age-input.tsx:24`                                                    | sim      |
| S22 | MedCalc diálogo idade crescimento — sem população selecionada, preenchendo (loading no botão), erro do motor                                                                                                              | `screens/medcalc/age-input.tsx:127`                                                   | sim      |
| S23 | MedCalc NIHSS — seção de estímulos; modal tela cheia cena/objetos (PDF externo, requer internet, erro) e cartão de leitura (zoom, erro de imagem)                                                                         | `screens/medcalc/stimuli.tsx:14`                                                      | sim      |
| S24 | MedCalc Ballard — ilustrações fechadas/abertas (imagens externas, imagem indisponível, erro ao abrir ficha)                                                                                                               | `screens/medcalc/stimuli.tsx:111`                                                     | sim      |
| S25 | Biblioteca — visão geral: carregando/erro do resumo, 5 cartões de contagem clicáveis                                                                                                                                      | `screens/library.tsx:694`                                                             | sim      |
| S26 | Biblioteca — abas Visão geral/Modelos/Timbrados/Prompts/Bases/Memórias; sem permissão de escrita (sem “Criar”)                                                                                                            | `screens/library.tsx:667`                                                             | sim      |
| S27 | Biblioteca coleção — carregando/erro da lista, lista em cartões, vazio (“Nenhum item encontrado”)                                                                                                                         | `screens/library.tsx:564`                                                             | sim      |
| S28 | Biblioteca — busca submetida (botão/teclado); conhecimento: trechos BM25 carregando/vazio/lista não clicável                                                                                                              | `screens/library.tsx:482`, `screens/library.tsx:542`                                  | sim      |
| S29 | Biblioteca — Ativos/Lixeira (modelos e prompts), restaurar, excluir com confirmação                                                                                                                                       | `screens/library.tsx:497`, `screens/library.tsx:629`                                  | sim      |
| S30 | Biblioteca item — badges escopo/integrado/padrão/favorito/categoria/ativa-inativa, texto integral, descrição/referência, ações por permissão/dono/builtin                                                                 | `screens/library.tsx:572`                                                             | sim      |
| S31 | Biblioteca — diálogo “Criar na biblioteca” (5 linhas) abrindo o editor da seção                                                                                                                                           | `screens/library.tsx:726`                                                             | sim      |
| S32 | Biblioteca editor (diálogo) — criar/editar por tipo; salvar pendente/erro (`Save`), cancelar; visibilidade, categoria, especialidade, favorito/padrão/ativa                                                               | `screens/library.tsx:194`                                                             | sim      |
| S33 | Biblioteca editor conhecimento — importar arquivo: lendo/OCR (botão ocupado + cancelar leitura), erro, OCR disponível, substituir texto (alerta), anexo com nº de caracteres                                              | `screens/library.tsx:311`                                                             | sim      |
| S34 | Biblioteca editor timbrado — 8 campos extras (profissional, CRM/UF, endereço, telefone, subtítulo, rodapé, cor hex, margem)                                                                                               | `screens/library.tsx:403`                                                             | sim      |
| S35 | Biblioteca modelo — seções do documento: título/texto por seção, subir/descer/remover, adicionar seção, prévia                                                                                                            | `screens/library-template-sections.tsx:17`                                            | sim      |
| S36 | Biblioteca modelo — campo IA: lista com remover, formulário inline, seletor “Tipo de campo” (diálogo dentro do diálogo), seção com campos IA (texto travado)                                                              | `screens/library-template-sections.tsx:58`                                            | sim      |
| S37 | Assistente — sem permissão de escrita clínica (acesso restrito)                                                                                                                                                           | `screens/assistant.tsx:234`                                                           | sim      |
| S38 | Assistente lista — carregando/erro, vazia, conversas recentes (linha inteira), busca submetida, Conversas/Lixeira                                                                                                         | `screens/assistant.tsx:509`                                                           | sim      |
| S39 | Assistente lixeira — linha não clicável + “Restaurar conversa”; nova conversa (pendente/erro no botão do cabeçalho)                                                                                                       | `screens/assistant.tsx:514`, `screens/assistant.tsx:570`                              | sim      |
| S40 | Assistente conversa — carregando/erro da conversa, barra superior (voltar, título, gerenciar)                                                                                                                             | `screens/assistant.tsx:250`                                                           | sim      |
| S41 | Assistente conversa vazia — “Como posso ajudar?”                                                                                                                                                                          | `screens/assistant.tsx:323`                                                           | sim      |
| S42 | Assistente mensagens — bolhas usuário/assistente com badge de autor, citações expandidas                                                                                                                                  | `screens/assistant.tsx:328`                                                           | sim      |
| S43 | Assistente gerenciar (inline) — renomear, mover à lixeira com confirmação                                                                                                                                                 | `screens/assistant.tsx:281`                                                           | sim      |
| S44 | Assistente compositor — finalidade (6 chips), esforço, prompt salvo, campo; sem autorização no atendimento (banner + tudo desabilitado)                                                                                   | `screens/assistant.tsx:420`                                                           | sim      |
| S45 | Assistente streaming — bolha “Resposta em andamento” (“Preparando resposta…” → texto parcial), botão “Gerando resposta…”, cancelar geração                                                                                | `screens/assistant.tsx:388`, `screens/assistant.tsx:463`                              | sim      |
| S46 | Assistente — erro de envio, geração interrompida (aviso), sucesso (campo limpo, conversa atualizada)                                                                                                                      | `screens/assistant.tsx:210`, `screens/assistant.tsx:461`                              | sim      |
| S47 | Configurações raiz — aparência (Claro/Escuro/Sistema), 4 grupos de páginas filtrados por permissão                                                                                                                        | `screens/settings.tsx:49`, `screens/settings.tsx:89`                                  | sim      |
| S48 | Configurações página — título da página + “Todas as configurações”, voltar físico                                                                                                                                         | `screens/settings.tsx:103`                                                            | sim      |
| S49 | Perfil — nome/CRM/especialidade, aviso de autodeclaração, perfil de documentos fechado/aberto (CRM, UF, RQE, contato), salvar                                                                                             | `screens/settings/account.tsx:23`                                                     | sim      |
| S50 | Perfil acesso — alterar senha (confirmação), salvar PIN, remover PIN (só se houver PIN)                                                                                                                                   | `screens/settings/account.tsx:137`                                                    | sim      |
| S51 | Clínica — carregando/erro, formulário editável ou somente leitura, servidor (origem, modo, banco) carregando/erro                                                                                                         | `screens/settings/account.tsx:211`                                                    | sim      |
| S52 | Equipe — carregando/erro da lista, linhas, membro expandido (permissão, redefinir senha, remover usuário, confirmações)                                                                                                   | `screens/settings/account.tsx:326`                                                    | sim      |
| S53 | Equipe sessões — carregando/erro, nenhuma sessão, lista com revogar (confirmação); adicionar usuário                                                                                                                      | `screens/settings/account.tsx:303`, `screens/settings/account.tsx:361`                | sim      |
| S54 | Cofre — hospedado (gerenciado), desbloqueado (bloqueio por inatividade, perfis na rede, desbloqueio do sistema, senha mestra, chave de recuperação exibida, bloquear), bloqueado                                          | `screens/settings/account.tsx:387`                                                    | sim      |
| S55 | IA — carregando/erro, mensagem inicial, um cartão por papel (gerenciado pelo servidor ou provedor)                                                                                                                        | `screens/settings/ai.tsx:132`                                                         | sim      |
| S56 | IA provedor — desativado/local/cloud ZDR/Nemotron/OpenMed/d1-2B, campos condicionais, aviso de texto direto, remover/manter chave                                                                                         | `screens/settings/ai.tsx:20`                                                          | sim      |
| S57 | IA — salvar provedores desabilitado sem edição, pendente, erro; descoberta de calculadoras embutida abaixo                                                                                                                | `screens/settings/ai.tsx:154`, `screens/settings/ai.tsx:168`                          | sim      |
| S58 | Descoberta de calculadoras — carregando/erro, ativar/desativar geral, busca, só desativadas, lista ativada/desativada (20 + mostrar mais), vazio                                                                          | `screens/settings/calculator-discovery.tsx:21`                                        | sim      |
| S59 | Backup — política carregando/erro, hospedado, formulário (automático, intervalo), salvar                                                                                                                                  | `screens/settings/backups.tsx:11`, `screens/settings/backups.tsx:87`                  | sim      |
| S60 | Backup cópias — criar versão clínica/completa, jobs carregando/erro/vazio, na fila/em andamento/concluído/falhou, snapshot clínico vs recuperação, salvar arquivo                                                         | `screens/settings/backups.tsx:101`                                                    | sim      |
| S61 | Backup restauração — escolher arquivo ou revisar cópia, senha, verificar (prévia pendente/erro/pronta/expirada), digitar RESTAURAR + confirmação, descartar                                                               | `screens/settings/backups.tsx:185`                                                    | sim      |
| S62 | Delta — status carregando/erro, dispositivos (badge Servidor), exportar com sequências opcionais, sucesso com SHA-256                                                                                                     | `screens/settings/delta-sync.tsx:66`                                                  | sim      |
| S63 | Delta importar — escolher/validar, validando, erro, prévia, digitar APLICAR + confirmação, aplicado (sucesso), descartar prévia                                                                                           | `screens/settings/delta-sync.tsx:123`                                                 | sim      |
| S64 | Delta conflitos — nenhum conflito, lista com badge, resolvedor inline carregando/erro, alternativas, versão selecionada, motivo + RESOLVER, resolvendo                                                                    | `screens/settings/delta-sync.tsx:203`, `screens/settings/delta-sync.tsx:234`          | sim      |
| S65 | Integrações sem `settings:manage` — só Google Agenda; com permissão: chaves de API + MCP + Google                                                                                                                         | `screens/settings/integrations.tsx:236`                                               | sim      |
| S66 | Chaves de API — carregando/erro, lista (ativa/revogada, revogar com confirmação), criar (tipo, escopos liga/desliga), token exibido uma vez/ocultar                                                                       | `screens/settings/integrations.tsx:22`                                                | sim      |
| S67 | MCP — carregando/erro, lista ativo/inativo, editar/testar (resultado)/excluir (confirmação), formulário novo/editar, cancelar; lista vazia sem mensagem                                                                   | `screens/settings/integrations.tsx:100`, `screens/settings/integrations.tsx:175`      | sim      |
| S68 | Google Agenda — privacidade, carregando/erro, status, aguardando autorização, sincronizando, último erro/sincronização                                                                                                    | `screens/settings/google-calendar.tsx:28`                                             | sim      |
| S69 | Google Agenda — não configurado/desconectado/token expirado (conectar/reconectar), conectado (direção, calendário carregando/erro, salvar), sincronizar agora, desconectar/cancelar autorização, sem escrita (só leitura) | `screens/settings/google-calendar.tsx:77`, `screens/settings/google-calendar.tsx:135` | sim      |
| S70 | Notificações — carregando/erro, 21 interruptores (gerais, 5 categorias × 3, prazos), horário do resumo, somente leitura sem escrita, salvar                                                                               | `screens/settings/preferences.tsx:60`                                                 | sim      |
| S71 | Lixeira geral — carregando/erro, vazia, itens com restaurar (confirmação) ou sem permissão                                                                                                                                | `screens/settings/preferences.tsx:25`                                                 | sim      |
| S72 | Pareamento rotas — ordem Automático/Tailscale/LAN, rotas salvas/atual, testar (pendente, latência, Offline, erro), badge Ativa                                                                                            | `screens/settings/preferences.tsx:201`                                                | sim      |
| S73 | Pareamento código — gerar link/código, link + token exibidos, copiado, ocultar, lista carregando/erro/vazia, revogado/conectado, revogar (confirmação)                                                                    | `screens/settings/preferences.tsx:280`                                                | sim      |
| S74 | Serviços — carregando/erro, vazio, lista ativo/inativo, editar/ativar/desativar/excluir (confirmação), somente leitura                                                                                                    | `screens/settings/schedule.tsx:142`                                                   | sim      |
| S75 | Serviço editor inline — novo/editar, modalidade, profissionais liga/desliga, salvar/cancelar                                                                                                                              | `screens/settings/schedule.tsx:83`                                                    | sim      |
| S76 | Horários disponibilidade — profissional, carregando/erro, antecedência, faixas (sem estado vazio), editor de faixa (dias/locais/serviços liga/desliga), nova faixa; sem escrita = seção ausente                           | `screens/settings/schedule.tsx:199`, `screens/settings/schedule.tsx:473`              | sim      |
| S77 | Bloqueios — filtro Ativos/Encerrados/Todos, carregando/erro, vazio, bloqueio externo somente leitura, excluir (confirmação), formulário de criação sempre aberto (período/faixa diária)                                   | `screens/settings/schedule.tsx:328`                                                   | sim      |
| S78 | Feriados — preferência carregando/erro, bloquear/liberar por padrão, próximos 365 dias carregando/erro, bloquear/liberar cada um; lista vazia sem mensagem                                                                | `screens/settings/schedule.tsx:519`                                                   | sim      |
| S79 | Locais — carregando/erro, lista, excluir (confirmação), criar local; lista vazia sem mensagem; sem gestão = só leitura                                                                                                    | `screens/settings/schedule.tsx:572`                                                   | sim      |
| S80 | Telemetria — carregando/erro, 4 interruptores sem descrição, desativar externo, erro ao salvar, atualização a cada 15 s                                                                                                   | `screens/settings/telemetry.tsx:13`                                                   | sim      |
| S81 | Telemetria diagnósticos da sessão — CPU/memória, GPU/VRAM, processos, fila, histórico, operações (só com diagnósticos locais)                                                                                             | `screens/settings/telemetry.tsx:61`                                                   | sim      |
| S82 | Transversal — confirmação `Save` (diálogo Cancelar/Confirmar), pendente “Aguarde…”, erro em banner sob o botão                                                                                                            | `screens/controls.tsx:53`, `clinical-alert.tsx:35`                                    | sim      |
| S83 | Transversal — diálogo padrão (título, fechar, rolagem interna), seletor em diálogo, verificação de acesso clínico sobre o diálogo                                                                                         | `ui.tsx:297`, `ui.tsx:385`                                                            | sim      |

**Total: 83 estados auditados.**

## 2. Achados

Resumo: **26 achados — 7 alta, 14 média, 5 baixa.**

### Alta

#### F-48 — Modal dentro de modal no editor de modelo da biblioteca (e alerta sobre o diálogo)

- **Tela/estado:** Biblioteca, editor de modelo → adicionar campo IA → “Tipo de campo” (S32, S36); importar conhecimento com texto existente (S33). **Regra:** #3. **Severidade:** alta. **Esforço:** M.
- **Evidência:** `screens/library.tsx:304` `<Dialog` … `screens/library.tsx:356` `<TemplateSections` dentro dele; `screens/library-template-sections.tsx:87` `<SelectField` com `label="Tipo de campo"`; a primitiva abre outro diálogo em `ui.tsx:423` `<Dialog title={label} onClose={() => setVisible(false)}>`. Idem confirmação: `screens/library.tsx:328` `showAlert(` dentro do mesmo editor, e `clinical-alert.tsx:56` `<Dialog title={confirmation.title} onClose={() => finish()}>`.
- **Por que viola:** dois overlays empilhados; voltar/fechar fica ambíguo (o `Dialog` ainda intercepta o voltar para dispensar teclado, `ui.tsx:315` `if (Keyboard.isVisible()) Keyboard.dismiss();`). É exatamente o seletor-sobre-modal que o guia proíbe.
- **Correção:** “Tipo de campo” como lista inline de opções (5 itens, padrão `OptionCard`/chips) dentro do formulário do campo IA; “Substituir o texto da fonte?” como estado do próprio diálogo do editor (troca o conteúdo, mantém o rascunho), não alerta por cima.

#### F-49 — Confirmação destrutiva com botão genérico “Confirmar” em toda a frente

- **Tela/estado:** transversal `Save` com `confirm` (S82): excluir item da biblioteca, mover conversa à lixeira, remover usuário, restaurar backup, revogar chave/sessão/pareamento, excluir serviço/local/bloqueio. **Regra:** #4. **Severidade:** alta. **Esforço:** P.
- **Evidência:** `screens/controls.tsx:95` `showAlert(label, confirm, [` e `screens/controls.tsx:97` `{ text: "Confirmar", onPress: submit },` — o botão nunca repete a ação; ex. `screens/library.tsx:648` `confirm={"Excluir “" + row.title + "”?"}`, `screens/settings/account.tsx:292` `label="Remover usuário"`. Pendente também apaga o verbo: `screens/controls.tsx:86` `label={mutation.isPending ? "Aguarde…" : label}`.
- **Por que viola:** o guia exige botão de confirmação = verbo + objeto, nunca “Sim/OK/Confirmar” em ação destrutiva; “Aguarde…” não diz o que está acontecendo (salvando? excluindo? restaurando?).
- **Correção:** `Save` recebe `confirmLabel` (default = próprio `label`, ex. “Excluir”, “Remover usuário”, “Aplicar restauração”) e pendente derivado do rótulo (“Excluindo…”, “Salvando…”) ou mantém o rótulo com spinner. Onde já há confirmação digitada (RESTAURAR/APLICAR/RESOLVER), remover a segunda confirmação genérica (ver F-63).

#### F-50 — Carregamento sem skeleton: spinner + “Carregando…” em todas as listas

- **Tela/estado:** todo `Load` (S01, S07, S25, S27, S38, S40, S51–S81). **Regras:** #10, #7. **Severidade:** alta. **Esforço:** G.
- **Evidência:** `screens/controls.tsx:34` `<Text style={[styles.loadingText, { color: colors.muted }]}>Carregando…</Text>` é o único estado pendente; não há componente skeleton em `ui.tsx` (exports vão de `Badge` a `Divider`, sem skeleton). Usos: `screens/library.tsx:564` `<Load query={items}>`, `screens/assistant.tsx:553` `<Load query={list}>`, `screens/settings/schedule.tsx:148` `<Load query={services}>` etc. Variantes do mesmo problema: `screens/medcalc/charts.tsx:62` `{query.isPending && <Message activity="load">Carregando curva…</Message>}` sem reserva da altura do gráfico (230dp, `screens/medcalc/plot.tsx:10` `const chartHeight = 230;`).
- **Por que viola:** conteúdo de formato conhecido (linhas, cartões, curva) entra sem caixa reservada: a tela salta quando os dados chegam e o CTA muda de lugar. O ponto positivo é não haver flash de vazio (o vazio só renderiza após sucesso) — falta o skeleton único no formato final.
- **Correção:** um skeleton de linha e um de cartão em `ui.tsx`, usados pelo `Load` (prop de formato), mesma altura das linhas reais (`Row` tem `minHeight: 48`, `screens/controls.tsx:248`); na curva, reservar 230dp + legenda. Carregamento <~200 ms pode não mostrar nada.

#### F-51 — Biblioteca: até 6 badges coloridos e texto integral em cada item

- **Tela/estado:** coleções da biblioteca (S30). **Regras:** #6, #5, #1. **Severidade:** alta. **Esforço:** M.
- **Evidência:** `screens/library.tsx:580` `<View style={styles.badgeRow}>` com escopo (`tone={row.scope === "organization" ? "blue" : "slate"}`, linha 581), `screens/library.tsx:584` `{row.builtin ? <Badge tone="sage">Integrado</Badge> : null}`, padrão (585), favorito âmbar (587), categoria (591) e `screens/library.tsx:593` `<Badge tone={row.active ? "green" : "slate"}>` “Ativa/Inativa”. Abaixo, `screens/library.tsx:598` `<Message muted>{row.text}</Message>` sem truncamento — e `row.text` é o corpo inteiro do prompt (`screens/library.tsx:144` `text: p.body,`), a instrução da memória (155) e o texto puro do modelo (127).
- **Por que viola:** badge em 100% das linhas, inclusive estado normal (“Pessoal”, “Ativa”, categoria), em 6 tons — nenhum selo se destaca e a cor não muda nenhuma decisão. Somado ao texto integral por item, a “lista” vira uma pilha de documentos: achar um modelo exige rolar o conteúdo de todos.
- **Correção:** item como linha (`Row`) com título + 1 linha de detalhe truncada (categoria · escopo em texto); badge só para exceção que muda a ação (“Inativa”, “Padrão” se for o critério da tela); texto completo só no editor/detalhe. Favorito pode ser estrela discreta, não pílula âmbar com texto.

#### F-52 — Páginas de configuração monolíticas: tudo aberto, sempre

- **Tela/estado:** IA (S55–S58), Horários (S76–S79), Backup (S59–S64), Notificações (S70). **Regra:** #5 (densidade). **Severidade:** alta. **Esforço:** G.
- **Evidência:** IA renderiza um cartão por papel e emenda a descoberta de calculadoras na mesma rolagem: `screens/settings/ai.tsx:140` `{AiRole.literals.map((role) =>` e `screens/settings/ai.tsx:168` `<CalculatorDiscoverySettings hub={hub} userId={user.id} />`, que por sua vez lista até 20 botões (`screens/settings/calculator-discovery.tsx:73` `{matches.slice(0, limit).map((entry) => (`). Horários empilha disponibilidade + bloqueios com formulário de criação sempre aberto + feriados de 365 dias + locais: `screens/settings/schedule.tsx:512` `<Blocks`, `screens/settings/schedule.tsx:519` `<Section title="Feriados nacionais">`, `screens/settings/schedule.tsx:572` `<Section title="Locais de atendimento">`, formulário em `screens/settings/schedule.tsx:407` `<Field label="Data inicial (AAAA-MM-DD)"`. Backup empilha política + cópias/jobs + restauração + delta inteiro: `screens/settings/backups.tsx:185` `{!managed && (` … `screens/settings/backups.tsx:285` `{!managed && <VaultDeltaSync {...props} />}`. Notificações: 3 + 5×3 + 3 interruptores (`screens/settings/preferences.tsx:117` `<Section key={k} title={title}>`).
- **Por que viola:** a tarefa de cada página é uma só (ex.: “bloquear um período”), mas formulários de criação, listas longas e subsistemas inteiros competem na mesma rolagem; nada recolhe atrás da ação que o abre. É a densidade que o ponto 5 manda podar — e aqui ela também empurra o botão salvar para longe do campo editado.
- **Correção:** formulário de criação só após “Novo bloqueio/Novo local/Adicionar…” (padrão já usado em Serviços/MCP); descoberta de calculadoras e delta como subpáginas próprias na lista de configurações; feriados com limite inicial (ex. próximos 10 + mostrar mais); papéis de IA recolhidos mostrando só o provedor atual.

#### F-53 — Alvos de toque abaixo de ~40dp nas primitivas mais usadas

- **Tela/estado:** chips de finalidade/filtros/legenda, segmentados, abas da biblioteca, tema, limpar busca (S04, S18, S26, S44, S47). **Regra:** #8. **Severidade:** alta. **Esforço:** P (primitiva) a M (revalidar telas).
- **Evidência:** `ui.tsx:1753` `minHeight: 32,` (`chip`, usado por `FilterChip`/`Choices`: finalidade do assistente `screens/assistant.tsx:436` `<Choices`, filtros `screens/library.tsx:499` `<FilterChip`, legenda da curva `screens/medcalc/plot.tsx:139` `<FilterChip`); `ui.tsx:1737` `minHeight: 36,` (`segmentedItem`: Todas/Favoritas/Recentes, esforço, visibilidade); `ui.tsx:1712` `minHeight: 38,` (`tabItem` da biblioteca); `screens/settings.tsx:159` `minHeight: 38,` (`themePill`); `ui.tsx:1614` `searchClear: { padding: 4 },` com ícone de 15 (`ui.tsx:903` `<Icon name="x" size={15} color={colors.muted} />`) ≈ 23dp, sem `hitSlop`. `SelectField` fica no limite: `ui.tsx:1461` `minHeight: 40,`.
- **Por que viola:** são os controles tocados entre atendimentos (filtrar, trocar finalidade, trocar aba); 32–38dp erra o toque e, no chip, o erro muda o estado clínico da conversa/filtro sem perceber.
- **Correção:** `minHeight: 44` em chip/segmentado/aba/pílula de tema (como já fazem `Action`, `ui.tsx:645` `sm: { minHeight: 44`, e `IconButton` com `hitSlop`, `ui.tsx:732`), ou `hitSlop` que complete 44dp sem inflar o visual; limpar busca com alvo de 44dp.

#### F-54 — Conflito de sincronização e restauração exibem JSON, IDs e hashes crus

- **Tela/estado:** resolvedor de conflitos delta (S64), prévia de restauração (S61), status delta (S62). **Regras:** #4, #9. **Severidade:** alta. **Esforço:** M.
- **Evidência:** `screens/settings/delta-sync.tsx:270` ``{`Base (v${review.commonAncestor.revision.version}): ${JSON.stringify(review.commonAncestor.value)}`}`` e `screens/settings/delta-sync.tsx:281` `<Message>{JSON.stringify(alt.value)}</Message>`; dispositivos são só ID truncado (`screens/settings/delta-sync.tsx:81` `title={shortId(device.deviceId)}`); prévia: `screens/settings/backups.tsx:238` `{preview.facts} fatos · {preview.projections} projeções`, `screens/settings/backups.tsx:242` `<Message>SHA-256 · {preview.sourceSha256}</Message>`.
- **Por que viola:** escolher “a versão ativa” de um registro clínico lendo JSON cru é decisão sem leitura possível — o padrão de apps reais (histórico de versões) mostra campo, valor antigo → novo, autor e data. Hash/ID integral também não muda a decisão de restaurar; ocupam a tela onde deveria estar “de quando é esta cópia e o que muda”.
- **Correção:** diff campo a campo com rótulos humanos (reaproveitar apresentadores existentes), data/autor/dispositivo com nome; SHA-256 e IDs atrás de “Detalhes técnicos” recolhido, copiável.

### Média

#### F-55 — MedCalc detalhe: moldura permanente em volta do formulário e do resultado

- **Tela/estado:** instrumento (S08, S14, S16). **Regras:** #5, #2. **Severidade:** média. **Esforço:** M.
- **Evidência:** antes do formulário, seção só com badges + botão favoritar (`screens/medcalc.tsx:334` `<Section>` … `screens/medcalc.tsx:342` `label={favorite ? "Remover das favoritas" : "Favoritar calculadora"}`); depois, sempre abertos, `screens/medcalc.tsx:362` `<Section title="Referências e verificação" icon="book-open">` com subseções aninhadas (367, 376) e limitações (`screens/medcalc.tsx:828` `<Section title="Limitações clínicas" icon="book-open">`); no resultado, “Dados utilizados” integral (`screens/medcalc.tsx:920`) mais dois caminhos para voltar a editar: segmentado `screens/medcalc.tsx:754` `["input", "Editar dados"],` e botão `screens/medcalc.tsx:927` `label="Editar dados utilizados"`.
- **Por que viola:** quem abre a calculadora quer preencher e calcular; referências/verificação são consulta ocasional, mas pagam rolagem em todo uso, e o resultado repete entradas já vistas. Dois controles para a mesma ação dividem a atenção.
- **Correção:** favoritar como `IconButton` no cabeçalho; categoria em texto sob o título; referências/verificação/limitações recolhidas (“Referências e limitações” expansível, mantendo visível qualquer limitação que mude a conduta); manter um só caminho de edição e “Dados utilizados” recolhido.

#### F-56 — Biblioteca: cartões de estatística duplicam as abas logo acima

- **Tela/estado:** visão geral (S25, S26). **Regra:** #5. **Severidade:** média. **Esforço:** P.
- **Evidência:** abas em `screens/library.tsx:688` `<TabBar` e, na “Visão geral”, os mesmos 5 destinos como cartões de contagem: `screens/library.tsx:699` `<StatCard` com `screens/library.tsx:710` ``value={`${data[section.id]} ${data[section.id] === 1 ? "item" : "itens"}`}``.
- **Por que viola:** é a fileira de estatística do exemplo do guia: a contagem não muda a decisão (abrir a seção), e a navegação existe duas vezes na mesma tela.
- **Correção:** remover a visão geral e abrir direto em Modelos (contagem pode ir na aba, `TabBar` já suporta `count`), ou remover as abas e manter só os cartões-linha. Não os dois.

#### F-57 — Subtítulos e avisos permanentes que repetem o título/contexto

- **Tela/estado:** hubs e formulários (S04, S09, S20, S26, S38, S47, S55, S59). **Regra:** #2. **Severidade:** média. **Esforço:** P.
- **Evidência:** `screens/medcalc.tsx:180` `subtitle="Instrumentos clínicos, escores e calculadoras."` sob “MedCalc Hub”; `screens/library.tsx:683` `subtitle="Modelos, timbrados e referências para o trabalho da clínica."`; `screens/settings.tsx:121` `subtitle="Perfil, clínica, segurança e integrações."`; banner permanente do formulário `screens/medcalc.tsx:767` `<Banner tone={ready ? "success" : "info"}>` (“Dados prontos…”/“Preencha os campos obrigatórios…”); `screens/medcalc/measurement-records.tsx:40` `As medições ficam apenas nesta avaliação. Use Nova avaliação para iniciar outro caso.`; `screens/medcalc/plot.tsx:155` `Toque na curva para consultar os pontos fornecidos pelo motor.`; `screens/settings/calculator-discovery.tsx:29` `Preferências pessoais. Calculadoras desativadas continuam disponíveis sob demanda.`
- **Por que viola:** texto que todo usuário relê em todo uso sem mudar a ação; o banner verde/azul ainda ocupa o topo do formulário clínico e muda de cor a cada campo (ver também F-62). Exceções que devem ficar: privacidade do Google Agenda, aviso de texto direto na IA, autodeclaração de CRM — consequência legal/clínica.
- **Correção:** apagar subtítulos dos hubs; banner só quando houver algo acionável (ex. primeira BST divergente), estado “pronto” indicado pelo próprio botão Calcular; instruções de uso uma vez (estado vazio/onboarding), não permanentes.

#### F-58 — Badge para estado normal: autor de cada mensagem, categoria/versão, “Ativa”

- **Tela/estado:** assistente (S42, S45), MedCalc detalhe (S08), pareamento (S72). **Regras:** #6, #1. **Severidade:** média. **Esforço:** P.
- **Evidência:** toda bolha ganha pílula: `screens/assistant.tsx:350` `<Badge` `tone={isUser ? "accent" : "primary"}` com “Você”/“Assistente Clínico” (354), repetido no streaming (`screens/assistant.tsx:397` `<Badge tone="accent">Você</Badge>`); MedCalc: `screens/medcalc.tsx:336` `<Badge tone="primary">{categoryLabel(descriptor.category)}</Badge>` e `screens/medcalc.tsx:337` `<Badge>Versão {descriptor.clinicalVersion}</Badge>`; rota atual: `screens/settings/preferences.tsx:262` `<Badge tone="blue">Ativa</Badge>` e latência verde em toda rota alcançável (258–260).
- **Por que viola:** alinhamento da bolha já diz o autor; categoria/versão são metadado, não exceção; “Ativa”/latência verde marcam o normal. Sobra badge que importa (“Resposta em andamento”, “Offline”, “Conflito”) competindo com decoração.
- **Correção:** autor em texto discreto ou nada (só no streaming); categoria/versão como texto muted sob o título; rota ativa em texto, badge só para “Offline”.

#### F-59 — Assistente: streaming empurra o compositor e triplica o indicador

- **Tela/estado:** conversa em geração (S44–S46). **Regras:** #7, #10, #5. **Severidade:** média. **Esforço:** G.
- **Evidência:** mensagens e compositor vivem na mesma rolagem, compositor depois das bolhas: `screens/assistant.tsx:388` `{permission && live?.threadId === selected ? (` … `screens/assistant.tsx:420` `<Section title="Nova mensagem" icon="sparkles">`; a bolha cresce com `screens/assistant.tsx:413` `{live.response || "Preparando resposta…"}`. Indicadores simultâneos: badge `screens/assistant.tsx:410` `Resposta em andamento`, botão `screens/assistant.tsx:466` `label={send.isPending ? "Gerando resposta…" : "Enviar"}` com spinner e “Cancelar geração” (494). Compositor sempre completo: 6 chips de finalidade (`screens/assistant.tsx:39` `const quickActions = [`), esforço (442) e campo — inclusive sem autorização, só desabilitado (421–457).
- **Por que viola:** conforme o texto chega, “Cancelar geração” e o campo descem para fora da tela — quem quer interromper precisa caçar o botão; e três sinais dizem a mesma coisa. Opções de finalidade/esforço pagam altura em toda mensagem.
- **Correção:** compositor fixo no rodapé (fora da rolagem) com mensagens rolando acima; um indicador só (badge na bolha ou botão, não ambos); finalidade/esforço recolhidos atrás de um controle (“Finalidade: Geral · Rápido”) que expande sob demanda.

#### F-60 — Padrões inventados: liga/desliga como botão “✓” e datas digitadas

- **Tela/estado:** escopos de API, profissionais/dias/locais/serviços, calculadoras, timeout do cofre; datas/horas em idade, bloqueios, disponibilidade, resumo diário (S21, S22, S58, S66, S70, S75–S77). **Regra:** #9. **Severidade:** média. **Esforço:** M.
- **Evidência:** `screens/settings/integrations.tsx:68` `label={(scopes.includes(s) ? "✓ " : "") + s}`; `screens/settings/schedule.tsx:59` `label={(selected.includes(id) ? "✓ " : "") + label}` (`SelectMany`, um botão de largura total por opção, sem `accessibilityState` de marcado); idem calculadoras (`screens/settings/calculator-discovery.tsx:79` `(data.excludedIds.includes(entry.id) ? " · Desativada" : " · Ativada")`) e timeout (`screens/settings/account.tsx:422` `label={v ? "Bloquear após " + v + " min" : "Desativar bloqueio por inatividade"}` ×4 botões). Datas: `screens/medcalc/age-input.tsx:87` `placeholder="AAAA-MM-DD HH:mm"`, `screens/settings/schedule.tsx:407` `<Field label="Data inicial (AAAA-MM-DD)"`, `screens/settings/preferences.tsx:103` `label="Horário do resumo (HH:MM)"`.
- **Por que viola:** apps reais usam checkbox/switch/linha com check e seletor de data/hora; botão com “✓” no rótulo não anuncia estado a leitor de tela nem parece alternável, e digitar `AAAA-MM-DD HH:mm` no celular é erro garantido (o próprio código precisa validar e mostrar erro preventivo).
- **Correção:** linha alternável única (checkbox/switch + `accessibilityState.checked`) reutilizada nos 4 lugares; seletor nativo de data/hora mantendo o formato interno; timeout como segmentado/seletor.

#### F-61 — Listas que não são linhas: cartão + botões para cada item

- **Tela/estado:** serviços, chaves, MCP, lixeira, tokens, feriados, locais, jobs, trechos de conhecimento, lixeira do assistente (S28, S39, S60, S66, S67, S71, S73, S74, S78, S79). **Regras:** #8, #5. **Severidade:** média. **Esforço:** M.
- **Evidência:** padrão repetido `screens/settings/schedule.tsx:152` `<Section key={s.id} title={s.name}>` + Editar/Ativar/Excluir empilhados; `screens/settings/integrations.tsx:36` `<Section key={k.id} title={k.name}>`; `screens/settings/preferences.tsx:33` `<Section key={t.entityType + t.entityId} title={t.title}>`. Linha que parece clicável e não é: trechos `screens/library.tsx:548` `<Row` sem `onPress` (com ícone e chevron ausente, mas mesmo visual das linhas clicáveis) e lixeira do assistente `screens/assistant.tsx:568` `onPress={mode === "active" ? () => select(t.id) : undefined}` com restaurar em botão abaixo.
- **Por que viola:** cada item vira um cartão com 2–3 botões de largura total: a lista fica longa, a ação principal não é a linha e o olho precisa ler botões repetidos (“Editar”, “Excluir”…) em vez de títulos. Trecho de conhecimento sem destino promete abertura que não existe.
- **Correção:** linha inteira clicável abrindo detalhe/edição, ação secundária rara em menu ou dentro do detalhe, destrutiva nunca como botão permanente da lista; trecho abre o documento de origem (ou perde o visual de linha).

#### F-62 — Conteúdo que chega tarde empurra o CTA (polling e mensagens condicionais)

- **Tela/estado:** backup/delta/google/telemetria, erros e sucessos inline (S46, S60–S63, S68, S80, S81). **Regra:** #7. **Severidade:** média. **Esforço:** M.
- **Evidência:** jobs com polling inserem cartões acima da restauração: `screens/settings/backups.tsx:65` `refetchInterval: (q) =>` (1200/8000 ms) e lista em `screens/settings/backups.tsx:118` `{r.jobs.map((job) => {`; telemetria `screens/settings/telemetry.tsx:18` `refetchInterval: 15_000,` com diagnósticos que mudam de altura (61–111); Google `screens/settings/google-calendar.tsx:67` `<Message activity="await">Aguardando autorização no navegador…</Message>` surge acima das ações; erro/aviso do assistente acima do Enviar (`screens/assistant.tsx:461` `{send.error ? <Banner tone="danger">{send.error.message}</Banner> : null}`); sucesso de cópia/token/link surge no meio do formulário (`screens/medcalc/result-actions.tsx:36`, `screens/settings/preferences.tsx:313`).
- **Por que viola:** botão que o usuário ia tocar desce no momento do toque; em tela de restauração/backup isso é risco operacional, não só estética.
- **Correção:** reservar a caixa do estado (altura mínima) ou inserir abaixo do CTA; atualização em segundo plano mantém o conteúdo e indica discretamente, sem remontar a lista; token/link em área própria após o botão, com altura reservada quando gerado.

#### F-63 — Estados vazios ausentes/inconsistentes e erro com cara de texto comum

- **Tela/estado:** cofre bloqueado, MCP/locais/feriados/faixas/calendários vazios, erro de telemetria/delta (S54, S63, S67, S69, S76, S78–S80). **Regra:** #10. **Severidade:** média. **Esforço:** P/M.
- **Evidência:** cofre não gerenciado e não desbloqueado renderiza `false`: `screens/settings/account.tsx:408` `s.state === "unlocked" && (` — página em branco sob o título. Listas sem vazio: `screens/settings/integrations.tsx:187` `r.servers.map((s) => (`, `screens/settings/schedule.tsx:575` `r.map((l) => (`, `screens/settings/schedule.tsx:546` `r.map((h) => (`, faixas `screens/settings/schedule.tsx:250` `{ranges.map((r) => (`; calendários vazios viram seletor sem opção (`screens/settings/google-calendar.tsx:162` `<SelectField` `label="Calendário"`). Erro sem destaque: `screens/settings/telemetry.tsx:59` `{update.isError && <Message>Não foi possível salvar as preferências.</Message>}` (sem `error`) e `screens/settings/delta-sync.tsx:144` `<Message muted activity={preflightJobQuery.data?.job.error ? undefined : "assemble"}>`. Vazios ora `EmptyState`, ora `Message` solto (`screens/settings/backups.tsx:117` `{!r.jobs.length && <Message>Nenhuma operação registrada.</Message>}`).
- **Por que viola:** carregando/vazio/erro precisam ser distinguíveis; tela em branco e erro muted leem como “nada aconteceu” — em segurança do cofre e telemetria, isso esconde estado que exige ação.
- **Correção:** um padrão de vazio (frase + ação quando houver) em todas as listas; estado explícito “Cofre bloqueado” com o que fazer; todo erro via `Message error`/`Banner tone="danger"`.

#### F-64 — Jargão de implementação como rótulo de usuário

- **Tela/estado:** biblioteca, delta, telemetria, integrações, IA, pareamento, clínica (S28, S51, S56, S62, S66, S67, S72, S80). **Regra:** #4. **Severidade:** média. **Esforço:** P.
- **Evidência:** `screens/library.tsx:543` `<Section title="Trechos encontrados (BM25)" icon="search">`; `screens/settings/delta-sync.tsx:68` `title="Sincronização entre cofres (arquivo .plumadelta)"` e “seq.” (152); `screens/settings/telemetry.tsx:44` `PostHog: {data.configured ? "configurado" : "não configurado"} · OTLP:`; escopos crus `screens/settings/integrations.tsx:38` `{k.tokenPrefix} · {k.scopes.join(", ")}`; `screens/settings/ai.tsx:36` `kinds.push(["cloud_zdr", "Cloud ZDR"]);`, `screens/settings/ai.tsx:34` `["openmed_pii", "OpenMed PII"]`; `screens/settings/preferences.tsx:228` `title="Rotas salvas (failover Tailscale / LAN)"`; servidor `screens/settings/account.tsx:230` `{s.network.mode} · {s.database.driver} · Banco criptografado`.
- **Por que viola:** mesmo em tela de administrador, o rótulo deve dizer o efeito (“Trechos encontrados”, “Enviar diagnósticos”, “Nuvem sem retenção (ZDR)”) e deixar o termo técnico como detalhe; hoje quem não conhece a implementação não sabe o que está ligando.
- **Correção:** rótulo pelo efeito + termo entre parênteses só onde ajuda suporte; escopos com nome humano; modo/driver do servidor em “Detalhes técnicos”.

#### F-65 — Interruptores sem descrição justamente onde o efeito não é dedutível

- **Tela/estado:** telemetria, notificações, MCP, backup (S59, S67, S70, S80). **Regra:** #2 (inverso: falta a frase que justificaria). **Severidade:** média. **Esforço:** P.
- **Evidência:** `SwitchRow` suporta descrição (`ui.tsx:1105` `export function SwitchRow({` com `description`), mas nenhum uso da frente passa uma: telemetria `screens/settings/telemetry.tsx:35` `<SwitchRow` só com `label={label}` para “Estatísticas de utilização”/“Desempenho e IA” (`screens/settings/telemetry.tsx:9`); `screens/settings/integrations.tsx:147` `<SwitchRow label="Permitir ferramentas futuras" value={all} onValueChange={setAll} />`; prazos de notificação `screens/settings/preferences.tsx:142` `["halfway", "Metade do prazo"],` sem dizer prazo de quê.
- **Por que viola:** o guia pede descrição só quando o efeito não é dedutível do nome — aqui é o caso (o que sai do servidor? ferramenta futura de quem? prazo de qual tarefa?) e ela falta, enquanto subtítulos óbvios sobram (F-57).
- **Correção:** uma frase de efeito nos interruptores ambíguos acima; manter os óbvios (“Som de avisos”, “Servidor ativo”) sem descrição.

#### F-66 — Vários botões primários competindo na mesma página

- **Tela/estado:** perfil, cofre, equipe, horários, backup (S49, S50, S52, S54, S60, S61). **Regra:** #5. **Severidade:** média. **Esforço:** P/M.
- **Evidência:** `Save` sem `variant` vira primário (`screens/controls.tsx:87` `variant={variant}` → `Action` default primary, `ui.tsx:602`); perfil tem “Salvar perfil” (`screens/settings/account.tsx:125`), “Alterar senha” (147), “Salvar PIN” (162) e “Remover PIN” (169) todos primários, compartilhando o mesmo campo “Senha atual” (138) entre três ações; cofre idem com alterar senha mestra/gerar chave/bloquear (475, 483, 499). CRM duplicado: campo desabilitado `screens/settings/account.tsx:46` `label="CRM"` quando o perfil de documentos está ativo e “Número do CRM”/“UF do CRM” logo abaixo (74, 80).
- **Por que viola:** sem hierarquia, tudo parece a ação principal; senha atual compartilhada entre blocos faz o usuário adivinhar a qual ação ela pertence. Campo desabilitado duplicado é ruído permanente.
- **Correção:** um primário por seção, demais secundários/destrutivos; agrupar senha atual dentro de cada ação ou deixar claro o bloco; esconder o CRM simples quando o perfil completo está ativo.

#### F-67 — Resultado: todas as métricas com a mesma superfície de tom

- **Tela/estado:** resultado MedCalc (S13). **Regras:** #1, #6. **Severidade:** média. **Esforço:** P.
- **Evidência:** tom único calculado em `screens/medcalc.tsx:983` `const toneColor =` / `screens/medcalc.tsx:991` `const toneSurface =` e aplicado a todos os cartões: `screens/medcalc.tsx:1009` `<ResultMetrics metrics={presentation.metrics} ink={toneColor} surface={toneSurface} />`; `screens/medcalc/result-layout.tsx:24` `{ backgroundColor: surface, borderColor: colors.border, flexBasis: 160 * fontScale },`.
- **Por que viola:** se o resultado é “danger”, métricas neutras (idade, peso, denominador) também ficam vermelhas; a cor deixa de apontar a exceção e vira fundo decorativo de todos os cartões — o oposto do ponto 6. (Avisos em banner com nível próprio estão corretos.)
- **Correção:** superfície neutra para métricas comuns; tom só na métrica principal/fora da faixa, com o texto da interpretação ao lado.

#### F-68 — Editor da biblioteca: diálogo gigante com salvar no fim da rolagem

- **Tela/estado:** editor criar/editar, sobretudo modelo e timbrado (S32, S34, S35). **Regras:** #5, #3 (fluxo longo em modal). **Severidade:** média. **Esforço:** M.
- **Evidência:** `Dialog` suporta rodapé fixo (`ui.tsx:302` `footer,`), mas o editor põe Salvar/Cancelar no fim do conteúdo rolável: `screens/library.tsx:423` `<ActionRow>` … `screens/library.tsx:426` `label="Salvar"`; dentro vão seções aninhadas + prévia completa (`screens/library-template-sections.tsx:171` `<Section title="Prévia do modelo">`) ou 8 campos de timbrado (`screens/library.tsx:403`).
- **Por que viola:** editar modelo é fluxo longo com prévia — pela régua do guia, isso é página, não modal; no modal, salvar exige rolar até o fim e a prévia compete com a edição na mesma coluna.
- **Correção:** curto prazo: `footer` fixo com Salvar/Cancelar e prévia recolhida; médio prazo: editor de modelo como tela própria, diálogo só para itens curtos (prompt/memória).

### Baixa

#### F-69 — Botões sem objeto: “Nova”, “Criar”, “Salvar”, “Mostrar mais”, “Ocultar”

- **Tela/estado:** assistente, biblioteca, descoberta, pareamento, delta, serviços (S31, S32, S39, S58, S64, S73, S74). **Regra:** #4. **Severidade:** baixa. **Esforço:** P.
- **Evidência:** `screens/assistant.tsx:518` `label="Nova"`; `screens/library.tsx:685` `canWrite ? <Action icon="plus" label="Criar" onPress={() => setMenu(true)} /> : undefined`; `screens/library.tsx:426` `label="Salvar"` (o diálogo já diz o quê, mas o botão sozinho não); `screens/settings/calculator-discovery.tsx:91` `<Action secondary label="Mostrar mais" onPress={() => setLimit(limit + 20)} />`; `screens/settings/preferences.tsx:326` `label="Ocultar"`; `screens/settings/delta-sync.tsx:315` `<Action size="sm" variant="secondary" label="Fechar" onPress={onClose} />`; título `screens/medcalc.tsx:178` `title="MedCalc Hub"`.
- **Por que viola:** verbo sem objeto obriga a ler o contexto; “MedCalc Hub” mistura inglês e jargão (“hub”) num título de trabalho.
- **Correção:** “Nova conversa”, “Criar na biblioteca”, “Salvar modelo/prompt/…”, “Mostrar mais calculadoras”, “Ocultar código”, “Fechar conflito”; título “Calculadoras” (ou “MedCalc”).

#### F-70 — Hub MedCalc: três filtros simultâneos e favoritas de sessão sem aviso

- **Tela/estado:** hub (S04, S05). **Regras:** #5, #4. **Severidade:** baixa. **Esforço:** P.
- **Evidência:** busca + segmentado + categoria empilhados (`screens/medcalc.tsx:183` `<SearchField label="Buscar calculadoras"`, 184 `<SegmentedControl`, 191 `<SelectField` `label="Categoria"`), mais dois botões de limpar (`screens/medcalc.tsx:199` `<Action secondary label="Limpar recentes"`, 204 `label="Limpar filtros"`). Favoritas/recentes são só de sessão (`screens/medcalc.tsx:124` `queryFn: () => emptyPreferences,` com `enabled: false`), fato só dito em “Sobre” (`screens/medcalc.tsx:168` `Os formulários desta tela não gravam resultados no prontuário. Favoritas e recentes são`).
- **Por que viola:** para achar uma calculadora conhecida, busca resolve; categoria em diálogo é o terceiro filtro permanente. E quem favorita espera persistência — a surpresa vem no próximo uso.
- **Correção:** categoria atrás de “Filtrar” ou chips roláveis; um limpar só; ou persistir favoritas, ou dizer “nesta sessão” junto de Favoritas/Recentes.

#### F-71 — Curva: mesmos dados três vezes e legenda que esconde sem dizer

- **Tela/estado:** gráfico MedCalc (S18). **Regras:** #5, #4. **Severidade:** baixa. **Esforço:** P.
- **Evidência:** pontos de referência sempre abertos (`screens/medcalc/plot.tsx:153` `<Section title="Pontos de referência" subtle>`), medições registradas (172), notas (182) e tabela paginada sob demanda (185–190) repetem os mesmos valores; legenda alterna visibilidade sem rótulo de ação: `screens/medcalc/plot.tsx:140` `label={line.label}` com `active={!hidden.includes(line.id)}` (141). Eixos duplicados em texto: `screens/medcalc/plot.tsx:43` `<Message>{chart.yLabel}</Message>` e 134 `<Message>{chart.xLabel}</Message>` além dos ticks.
- **Por que viola:** a curva é o conteúdo; três tabelas em volta pagam rolagem no resultado. Chip de legenda ativo/inativo não diz “toque para ocultar”.
- **Correção:** pontos de referência só do ponto tocado (uma linha), tabela continua sob demanda; legenda com estado textual ou ícone de olho; rótulo de eixo junto ao eixo, uma vez.

#### F-72 — Busca inconsistente entre telas e seletor com seta de navegação

- **Tela/estado:** MedCalc vs biblioteca/assistente; todo `SelectField` (S04, S28, S38, S83). **Regras:** #9, #5. **Severidade:** baixa. **Esforço:** P.
- **Evidência:** MedCalc filtra ao digitar (`screens/medcalc.tsx:155` `const deferredSearch = useDeferredValue(search);`); biblioteca/assistente só ao submeter, com botão duplicando o Enter do teclado: `screens/library.tsx:493` `<Action size="sm" variant="secondary" label="Buscar" onPress={search.submit} />`, `screens/assistant.tsx:550` idem, placeholder genérico `screens/library.tsx:487` `placeholder="Buscar…"`. Seletor usa seta de “ir para outra tela”: `ui.tsx:420` `<Icon name="chevron-right" size={16} color={colors.muted} />`.
- **Por que viola:** mesmo gesto, comportamentos diferentes — quem aprende numa tela erra na outra; botão “Buscar” ao lado do campo é caminho duplicado. Chevron para a direita promete navegação, não lista de opções.
- **Correção:** busca ao vivo nas três (com debounce) e sem botão; `chevron-down` no seletor (ou manter diálogo, mas com pista de escolha).

#### F-73 — Agrupamento e metadado duplicados em configurações/resultado

- **Tela/estado:** raiz de configurações (S47), resultado MedCalc (S08, S13). **Regras:** #9, #2. **Severidade:** baixa. **Esforço:** P.
- **Evidência:** “Notificações” mora no grupo de equipe/dispositivos: `screens/settings.tsx:21` `["preferences", "Notificações", "settings:read", Preferences, "bell"],` dentro de `screens/settings.tsx:38` `title: "Equipe, dispositivos e integrações",`. Versão clínica aparece no cabeçalho (`screens/medcalc.tsx:337` `<Badge>Versão {descriptor.clinicalVersion}</Badge>`) e de novo no fim do resultado (`screens/medcalc.tsx:1070` `<Message muted>Versão clínica {version}</Message>`).
- **Por que viola:** quem procura notificação não olha em “Equipe”; versão repetida é metadado sem decisão nova (no resultado ela tem valor de registro — é lá que deve ficar, uma vez).
- **Correção:** Notificações em “Geral, segurança e IA” ou grupo próprio; versão só no resultado/texto copiado.

## 3. Conformidades (com evidência)

1. **Linha inteira clicável onde há navegação (#8):** `Row` é um único alvo com chevron como pista — `screens/controls.tsx:191` `return onPress ? (` … `screens/controls.tsx:248` `minHeight: 48,`; usado no hub MedCalc (`screens/medcalc.tsx:238` `<Row`), conversas (`screens/assistant.tsx:563`), configurações (`screens/settings.tsx:130`), criar na biblioteca (`screens/library.tsx:729`). `Action`/`IconButton` respeitam 44dp: `ui.tsx:645` `sm: { minHeight: 44` e `ui.tsx:732` `hitSlop={pad}`.
2. **Sem flash de estado vazio (#10):** vazio só renderiza dentro do sucesso do `Load` — ex. `screens/library.tsx:657` `<EmptyState icon="book-open" title="Nenhum item encontrado">` após `screens/library.tsx:564` `<Load query={items}>`; idem MedCalc e assistente. Falta o skeleton (F-50), não sobra vazio indevido.
3. **Cor com significado no resultado e na curva (#1/#6):** tom por severidade (`screens/medcalc.tsx:978` `(details?.severity === "high" || details?.severity === "critical"`) e avisos por nível (1036–1042); séries da curva com legenda nomeada (`screens/medcalc/plot.tsx:8` `const lightColors = ["#147a72", "#a53f57", "#6061b6", "#9a6100", "#2184a6", "#5b7022", "#a24c24"];` + swatch/rótulo em 137–140) — cor distingue séries, não decora categorias; no hub, categoria é texto (`screens/medcalc.tsx:241` `detail={categoryLabel(descriptor.category)}`), sem arco-íris por calculadora.
4. **Copy verbo + objeto na maioria das ações (#4) e confirmação digitada no irreversível:** `screens/library.tsx:69` `templates: "Criar modelo de documento",`, `screens/medcalc/result-actions.tsx:22` `label={copied ? "Copiado" : "Copiar resultado e entradas"}`, `screens/settings/backups.tsx:251` `label="Digite RESTAURAR para confirmar"`. O desvio é o botão genérico da confirmação (F-49), não os rótulos de origem.
5. **Mídia com caixa reservada (#7) e modal justificado (#3):** Ballard com tamanho fixo `screens/medcalc/stimuli.tsx:150` `style={{ width: 100, height: 70, backgroundColor: "#ffffff" }}`, NIHSS com proporção `screens/medcalc/stimuli.tsx:81` `aspectRatio: stimulus.width / stimulus.height,` e estímulo em tela cheia para o paciente com volta nomeada (`screens/medcalc/stimuli.tsx:45` `<Action secondary label="Voltar ao examinador" onPress={close} />`) — camada única e com propósito clínico.
6. **Sem permissão explicado, não só escondido:** assistente `screens/assistant.tsx:237` `<EmptyState icon="shield" title="Acesso restrito ao profissional clínico">` e conversa sem autorização mantém histórico com banner (`screens/assistant.tsx:423` `Assistente sem autorização neste atendimento. O histórico continua disponível.`).

## 4. Não verificável só pelo código

- **Conteúdo vindo de dados/catálogo:** descrições e `helper` de cada instrumento (`screens/medcalc.tsx:331` `subtitle={descriptor.description}`, `screens/medcalc.tsx:602` `helper={node.helper}`), detalhes de cada opção clínica, referências/limitações, texto de privacidade do Google Agenda (`screens/settings/google-calendar.tsx:59` `<Message>{googleCalendarPrivacy}</Message>`), rótulos de papéis de IA e de direção do Google, escopos de API e mensagens de erro do servidor — comprimento, clareza (#2/#4) e densidade real dependem desses textos, fora do escopo lido.
- **Renderização real:** alturas finais com fonte ampliada (`fontScale`), quebra de chips/botões em telas estreitas, contraste dos tons de badge/curva nos dois temas, animação de entrada (`AnimatedEntrance`/segmentado) e se o salto de layout (F-50/F-62) é perceptível — exige aparelho/emulador com rede/CPU limitadas.
- **Comportamento de plataforma:** ordem visual de dois `Modal` empilhados no Android (F-48), voltar físico dentro de diálogo com teclado, leitor de tela nos chips/segmentados e no gráfico (`accessibilityLabel` existe, `screens/medcalc/plot.tsx:56`), e o que acontece ao sair do app durante autorização do Google/streaming.
- **Estados que o código não distingue:** offline vs servidor fora do ar vs sem permissão chegam como o mesmo erro de query (texto de `formatUserError` fora do escopo); sucesso de vários `Save` é só a lista atualizar, sem confirmação visual — se isso basta, só teste com usuário diz.
- **Frequência real:** quantos itens típicos têm biblioteca/jobs/feriados/calculadoras e quantas métricas um resultado típico mostra — a severidade de F-51/F-52/F-67 assume listas não triviais; com 3 itens, parte vira só ruído visual.

---
