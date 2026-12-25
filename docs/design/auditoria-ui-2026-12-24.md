# Auditoria de UI do Pluma Health — relatório consolidado

Régua: [guia-ui-unslop.md](guia-ui-unslop.md), as 10 regras derivadas do vídeo
"How to unslop your UI, part 1" (@gkurttech). Método: somente leitura de
código, percorrendo todos os estados de interface implementados, área a área,
e depois uma verificação adversarial dos achados mais graves. Nenhum código
foi alterado. Segurança clínica vence estética em toda a auditoria: alerta de
alergia, confirmação de irreversível e bloqueio de emissão foram tratados
como exceção legítima do guia, não como violação.

## 1. Resumo executivo

**O que foi auditado.** Snapshot da branch `dev` em `bad2f74` (24/12/2026),
em seis áreas: A shell/auth/dashboard/agenda (web), B pacientes/prontuário
(web), C consulta/documentos (web), D biblioteca/assistente/pendências/MedCalc
(web), E configurações/impressão/captura/cofre nativo (web) e F Android
(cliente inteiro). Cada área enumerou os estados implementados no código
(rota × painel/modal × carregando/vazio/erro/sucesso/sem-permissão e
equivalentes) e auditou cada estado contra as 10 regras.

**Estados enumerados por área** (contagens declaradas por cada relatório; os
métodos de contagem diferem entre áreas — A conta estados agrupados, D conta
grupos, E conta combinações rota×painel×estado, F soma três frentes com
primitivas compartilhadas contadas mais de uma vez — portanto a soma não é um
total de estados únicos):

| Área | Estados declarados                             | Método                                                                                               |
| ---- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A    | 112 agrupados (~130 distintos com sub-estados) | 78 shell/auth/cofre + 34 dashboard/agenda                                                            |
| B    | 60                                             | estados auditados                                                                                    |
| C    | 78                                             | estados enumerados                                                                                   |
| D    | 46 grupos                                      | 24 biblioteca + 16 assistente/pendências + 6 tipos de tela MedCalc, cobrindo 151 folhas calculadoras |
| E    | ~238                                           | combinações rota/seção × painel/modal × estado                                                       |
| F    | 267                                            | F1 50 + F2 134 + F3 83, primitivas compartilhadas repetidas entre frentes                            |

Soma das contagens declaradas: 801 (com as ressalvas acima; não é contagem de
estados únicos do app).

**Achados.** 260 no total, somando as contagens declaradas: 53 altos, 142
médios, 65 baixos (A 50, B 25, C 20, D 53, E 39, F 73). IDs são rastreáveis
aos relatórios por área; o índice completo está no apêndice.

**Verificação adversarial.** Os 53 altos foram reabertos um a um no código,
com busca ativa de guards, listeners, cache compartilhado e estados
alternativos que pudessem invalidá-los, mais uma amostra de 12 médios (2 por
relatório). Resultado:

- Dos 53 altos, **23 sustentam severidade alta** (4 confirmados, 19
  confirmados com ressalva de escopo), **28 foram rebaixados** (25 para média,
  3 para baixa: E-03, E-10, E-11) e **2 foram refutados** (D-03, E-01).
- Descontadas as duplicações (mesma primitiva contada várias vezes no Android
  e o mesmo problema nas duas plataformas), os 23 IDs correspondem a **18
  problemas únicos** de prioridade alta — a verificação fala em "~17"; a
  aritmética dela (23 − 3 duplicações do F − 2 fusões web×Android) dá 18.
  Agrupados por tema, são 15 temas (§2).
- Na amostra de médios, metade sustenta a severidade (6 de 12), 5 descem para
  baixa e 1 é refutado (D-09). A calibração falha nos dois sentidos: **E-14**,
  médio confirmado ("nenhum conflito" falso durante a espera do delta), é
  mais grave que vários altos rebaixados e entra na fila prioritária.
- Veredito sobre os relatórios: **factualmente confiáveis, mal calibrados em
  severidade.** Em 65 achados conferidos, só 3 foram refutados — todos pela
  mesma causa, o guard pai (`VaultAccessGate` + `SessionLayout`, que resolvem
  sessão/cofre antes de qualquer rota montar) ignorado. Nenhum fato central de
  código era fabricado; houve deslizes menores de linha/contagem (ex.: C-04
  l.73→95, B-16 são 8 painéis e não 7, F-51 máximo de 5 badges e não 6). O
  erro dominante foi usar "alta" para violação clara da regra ou risco
  hipotético, em vez de impacto na tarefa.

**A frase que resume a auditoria:** o app não tem problema de enfeite
sistêmico — tem três famílias de defeito reais: **estado falso durante a
espera** (erro/vazio/sem-autorização afirmados antes da resposta), **selo e
cor no estado normal diluindo o alerta clínico** e **densidade nas telas
principais de trabalho** (consulta, resumo, configurações de dados), mais um
defeito de primitiva no Android (modal dentro de modal) que se repete em todo
o cliente.

## 2. Os problemas que realmente importam

Os 18 problemas únicos de prioridade alta que sobreviveram à verificação
(23 IDs), mais E-14 promovido, agrupados em 15 temas. Severidade aqui é a da
verificação adversarial, não a dos relatórios originais.

### Tema 1 — Entrada travada fingindo carregar (A-01, A-02) · #10/#4

- **Tela/estado:** login clínico e gate de acesso, quando a consulta de
  setup/perfis (A-01) ou de sessão (A-02) falha com erro não tratado
  (ex.: 500).
- **Dano:** "Carregando acesso local..."/"Verificando acesso" eternos, sem
  erro nem botão de tentar de novo, inclusive em rota pública. O médico fica
  preso na tela de entrada achando que ainda está carregando. Há auto-retry
  invisível (transitório se cura), mas erro persistente não tem saída além de
  recarregar a página.
- **Correção:** branch de erro explícito nos dois pontos, com causa em
  linguagem simples + "Tentar novamente". Esforço P cada.

### Tema 2 — Segurança silenciosa na entrada e na saída (A-03, A-06) · #4/#10

- **A-03, onboarding do cofre:** a senha do perfil é criada como cópia da
  senha mestra (truncada em 128 caracteres) sem avisar. Reuso sem consentimento
  informado; com mestra >128, a senha de login é uma versão truncada que o
  usuário desconhece e a mestra digitada no login falhará.
- **A-06, shell:** trancar o cofre falhando com erro 500 deixa o cofre
  desbloqueado no servidor, mas a sessão local já foi zerada e o usuário cai
  no login achando que trancou — falha silenciosa de lock com aparência de
  sucesso.
- **Correção:** uma frase junto ao campo da senha mestra ("esta também será a
  senha do seu perfil") e alinhar o limite; toast/banner de erro em
  bloquear/trancar. Esforço P.

### Tema 3 — Alerta clínico diluído pelo estado normal (B-11 = F-16) · #6/#1

- **Tela/estado:** cabeçalho do prontuário, web e Android, em todo paciente.
- **Dano:** quatro chips sempre coloridos (Alergias vermelho, Alertas âmbar,
  Problemas azul, Medicamentos verde) mesmo vazios — "Alergias: sem registro"
  em vermelho — mais idade em badge azul. O olho vê vermelho em 100% dos
  prontuários e aprende a ignorar exatamente a cor reservada a perigo.
  Mitigação parcial na web: alergia presente sobe para junto do nome; não
  resolve o treino de ignorar.
- **Correção:** uma regra única nas duas plataformas — selo/cor só com
  registro ativo; negativo explícito ("sem alergia registrada") em texto
  comum, porque ele tem valor clínico; idade em texto. É o alto mais sólido
  da auditoria e dos mais baratos.

### Tema 4 — Densidade da tela de consulta (C-02 web, F-19 Android) · #5

- **Tela/estado:** workspace da consulta, a tela principal de trabalho, nas
  duas plataformas.
- **Dano:** na web, cinco sistemas de navegação simultâneos (abas do
  prontuário + nav de etapas + abas de documento + dock + tipos de conduta),
  com duplicação literal nav↔dock ("Revisar propostas" = "Propostas IA") e
  fileira de condutas sempre exposta. No Android, gravação, uso de IA, cinco
  campos, quatro selects de revisão, ações e evolução compartilhada empilhados
  em cards de mesmo peso. Ressalva: o estado máximo web exige escrita + IA
  permitida, e a nav fixa tem função em viewport estreita — não apagar sem
  resolver o acesso em tela estreita.
- **Correção:** um sistema de navegação só, um CTA primário, painel que não é
  da tarefa atual recolhe ou vira aba. Estrutural, esforço G/M.

### Tema 5 — Perda de trabalho longo sem aviso (D-02) · #3

- **Tela/estado:** editores em modal da biblioteca (modelos, conhecimento).
- **Dano:** Esc/Fechar descartam direto, sem rastrear "sujo" nem confirmar.
  Um modelo clínico inteiro ou OCR de até 500 mil caracteres revisado à mão se
  perde por um Esc acidental, sem rede. Clique no backdrop não fecha (só Esc
  e "Fechar").
- **Correção:** confirmação de descarte como estado do mesmo modal, só quando
  houver alteração. Esforço M.

### Tema 6 — "Sem autorização" falso no assistente (D-04) · #10/#4

- **Tela/estado:** conversa do assistente vinculada a consulta, e qualquer
  thread existente, a cada abertura a frio.
- **Dano:** o aviso de falta de autorização de IA e o composer desabilitado
  aparecem enquanto a verificação ainda não resolveu — afirmação falsa sobre
  consentimento, com salto de layout quando some. Conversa nova avulsa não
  pisca.
- **Correção:** estado "verificando autorização…" até resolver; o fail-closed
  no envio pode continuar, a afirmação é que não pode preceder a verificação.
  Esforço M.

### Tema 7 — Estado falso acionável em backup (E-04) · #10/#7

- **Tela/estado:** configurações de dados/backup, primeiro acesso.
- **Dano:** durante a espera, a tela afirma "Nenhuma versão clínica
  publicada" e mantém criar cópia, descartar prévias e restaurar montados e
  acionáveis sobre um estado que ainda não chegou. Em tela de recuperação,
  estado falso acionável é risco, não ruído.
- **Correção:** nada acionável nem afirmativo antes de policy/jobs
  resolverem; skeleton/espera nomeada. Esforço M.

### Tema 8 — Densidade da seção de dados (E-05) · #5

- **Tela/estado:** configurações › dados (backup/delta), a seção mais densa
  do app: 21 campos, 17 checkboxes, 4 painéis + 2 de delta, quase tudo aberto.
- **Dano:** mistura tarefa frequente (criar/restaurar cópia) com configuração
  rara (RFC 3161, retenção, fuso) sem recolhimento. Parte é condicional, mas
  continua sendo o teto de densidade, com padrão de `<details>` já existente
  em outra seção.
- **Correção:** recolher configuração rara atrás de disclosures; tarefa
  frequente primeiro. Esforço G, mas fatiável.

### Tema 9 — Decisão sobre conflito sem identificar o registro (E-07 = F-54, + E-14) · #4/#10

- **Tela/estado:** resolvedor de conflitos do delta, web e Android; lista de
  conflitos durante a espera (E-14).
- **Dano:** na web, a lista de conflitos identifica cada um só por UUID cru,
  sem dispositivo/autor (o `actorId` existe no contrato e nem é exibido); no
  Android, as alternativas são JSON cru — escolher a versão ativa de um
  registro clínico sem leitura possível. E antes de a lista chegar, E-14
  mostra "Nenhum conflito pendente" — falso negativo transitório em revisão
  de conflito clínico.
- **Correção:** triagem humana na lista (registro, origem, datas), diff
  legível campo a campo no resolvedor, e estado de espera que nunca afirma
  ausência. Esforço M (E-14 é P).

### Tema 10 — Modal dentro de modal sistêmico no Android (F-01 = F-17, subcaso F-48) · #3

- **Tela/estado:** todo o cliente Android — `SelectField` é um `Dialog`/
  `Modal`, e qualquer select dentro de diálogo empilha modal sobre modal
  (agendamento, paciente, documento, exportação, evolução, editor de modelo).
- **Dano:** desorientação de camadas (voltar fecha o quê?); o estado do
  formulário é preservado, então não há perda — é defeito de primitiva, e é
  por isso que é alto: toda tela futura herda.
- **Correção:** `SelectField` inline expansível/combobox dentro do próprio
  contêiner (a maioria tem 2–5 opções; segmented/chips resolvem). Uma correção
  fecha F-01, F-17 e F-48.

### Tema 11 — Confirmação global empilha sobre diálogo (F-02) · #3

- **Tela/estado:** Android, qualquer confirmação disparada de dentro de um
  diálogo (conflito de agenda no formulário, biblioteca, trancar cofre sobre
  o drawer).
- **Dano:** terceiro estado visual sobre o formulário em modal; contexto do
  que será confirmado fica escondido (mitigado pelo título repetir a ação).
  A maioria dos usos é em página, sem empilhamento — alto como risco
  estrutural da primitiva, não como ocorrência ubíqua.
- **Correção:** confirmação como estado do próprio diálogo; reversível sem
  confirmação, com Desfazer.

### Tema 12 — Alvos de toque pequenos nas primitivas Android (F-09 = F-22 = F-53) · #8

- **Tela/estado:** chips de filtro (32dp), limpar busca (~23dp), segmentado
  (36dp) e abas (38dp) — as primitivas mais tocadas do cliente.
- **Dano:** toque errado/recorrente entre atendimentos. Botões principais já
  são 44dp (correto); select de 40dp e switch de 42dp atendem o guia e não
  são violação.
- **Correção:** chip e limpar-busca a 44dp ou `hitSlop` compensatório — uma
  linha de estilo cada, fecha três IDs.

### Tema 13 — Resumo do prontuário que não resume, no Android (F-20) · #5

- **Tela/estado:** aba Resumo do prontuário Android.
- **Dano:** pilha de quatro painéis (editor de resumo com 5 campos sempre
  editáveis, vitais com formulário aberto, segurança, labs), com o mesmo
  painel de labs repetido na aba Exames. É a aba de entrada do prontuário.
  (O equivalente web, B-16, foi rebaixado para média: lá há grade de duas
  colunas, prévias limitadas e disclosures; a densidade percebida precisa de
  screenshot com dados sintéticos realistas em cofre temporário antes de virar decisão.)
- **Correção:** resumo como síntese com prévias e links para a aba dona do
  dado; labs num lugar só. Esforço M.

### Tema 14 — Listas clínicas sem estado de carregamento no Android (F-21) · #10

- **Tela/estado:** exames, atestados, labs, vitais e transcrição no Android.
- **Dano:** área em branco indistinguível de "sem exames/sem labs" e
  "Aguardando transcrição" antes da resposta — em prontuário, estado vazio
  errado é risco de leitura clínica, não defeito visual. Distinto de "sem
  skeleton" (F-03/F-50, médios): aqui falta o estado, não o formato.
- **Correção:** pendente/vazio/erro explícitos onde faltam. Correção
  localizada, esforço M.

### Tema 15 — Biblioteca Android como pilha de documentos (F-51) · #6/#5

- **Tela/estado:** lista da biblioteca no Android (modelos, prompts,
  memórias).
- **Dano:** cada item mostra até 5 badges (não 6, como dizia o relatório) e o
  texto integral do item; achar um modelo exige rolar o conteúdo de todos.
- **Correção:** lista de linhas com título + prévia truncada, selo só na
  exceção, detalhe ao abrir. Esforço M.

## 3. Padrões transversais por regra do guia

Contagem de achados por regra: um achado pode citar mais de uma regra, então
a soma (374 citações) passa dos 260 achados. Contagem feita sobre a regra
declarada no título/cabeçalho de cada achado.

| Regra                             | Achados que a citam | Veredito geral                                            |
| --------------------------------- | ------------------- | --------------------------------------------------------- |
| #1 Sem bordas/cor decorativa      | 19                  | Conforme na essência; violações localizadas               |
| #2 Apagar texto extra             | 39                  | Violações localizadas e recorrentes                       |
| #3 Nunca aninhar modais           | 19                  | Sistêmico no Android; localizado e mitigado na web        |
| #4 Copy simples                   | 66                  | Violações localizadas, em volume                          |
| #5 Criticar e apagar mais         | 88                  | Sistêmico nas telas principais                            |
| #6 Badges só para exceções        | 27                  | Sistêmico como padrão, quase nunca alto isolado           |
| #7 Sem layout shift               | 33                  | Violações localizadas; magnitude não medida               |
| #8 Linha inteira clicável         | 21                  | Violações localizadas; primitiva Android abaixo do mínimo |
| #9 Estudar apps reais             | 20                  | Conforme na essência; desvios pontuais                    |
| #10 Um skeleton só / estado certo | 42                  | Sistêmico no formato; estado falso é o dano real          |

**#1 — Cor decorativa (19). Conforme na essência.** Nenhuma borda esquerda
colorida nas listas principais (A, C e E varreram e não acharam; a única
`border-l-4`, em D-51, é zona de risco com título — exceção legítima). O que
sobra é cor como código sem legenda: tons por campo de prescrição (C-13),
pílulas de categoria/finalidade no hub MedCalc (D-06), sistema de 8 tons em
painéis neutros das calculadoras bespoke (D-51), avatar por hash do nome
(A-25, F-05/F-26 — rebaixados, tint suave funciona como pista de varredura).
Ressalva recorrente da verificação: cor escolhida pelo usuário e consistente
(grupos de pacientes, B-02/F-05) não é arco-íris por índice; o defeito
estreito é reutilizar superfícies semânticas (danger/warning/success) para
categoria comum. O caso grave de cor é o tema 3 (B-11/F-16), que é #6 com #1.

**#2 — Texto extra (39). Violações localizadas e recorrentes.** Subtítulo que
repete o título, descrição de seção que reescreve o nome da seção, nota
repetida em cada card: A-12, B-18, C-06, D-31, D-32, D-39, D-48, E-17, E-32,
F-07, F-33, F-57. Nenhum é alto; juntos são a remoção pura mais barata da
auditoria. Conforme onde importa: formulário de pendência sem helper text
(D), recibo da chave de recuperação com texto de consequência (A), limites e
fontes das calculadoras (D).

**#3 — Modais aninhados (19). Sistêmico no Android, localizado na web.** No
Android é a primitiva (tema 10 e 11). Na web há casos reais — A-35 (cadastro
dentro do agendamento), B-05, B-15 (Ctrl+K sobre modal), C-01 (entrega dentro
da prévia), D-01 (macros sobre editor), D-37 (busca rápida sobre modo
paciente), E-22 — mas quase todos mitigados por `<dialog>` nativo (Esc só no
topo, foco restaurado, estado preservado), por isso desceram para média/baixa.
Conforme: palette e popovers fecham antes de abrir a próxima camada (A),
confirmação/renomear como estado da linha e painéis inline no assistente (D),
arquivar com Desfazer sem modal de confirmação (B), nenhuma ocorrência em E.

**#4 — Copy simples (66, a segunda maior família). Violações localizadas, em
volume.** Três subfamílias: botão vago ou "Confirmar" genérico em destrutivo
(A-28, C-12, C-16, D-42, D-49, E-21, F-14, F-49, F-69 — um padrão de
`ConfirmDialog` resolve todos); jargão e ID cru na cara do usuário (A-16,
E-06, E-07/F-54, F-12, F-28, F-64); erro cru do servidor ou sem saída (A-18,
D-16, D-26, E-23). O caso com dano clínico é decisão sobre dado não
identificado (tema 9) e o contexto do paciente invisível no assistente
(D-25). Conforme: copy majoritariamente literal na agenda e nas portas de
entrada (A, F), confirmações digitadas RESTAURAR/APLICAR/RESOLVER com prévia
do efeito (E), botões de impressão que dizem a validade do papel (E).

**#5 — Densidade e duplicação (88, a maior família). Sistêmico nas telas
principais.** Consulta (tema 4), resumo (tema 13, B-16 na web), seção de
dados (tema 8), configurações em rolagem única (E-08, E-09, F-52 — médios:
configuração ocasional com painéis nomeados é convenção de apps reais),
biblioteca com três caminhos para o mesmo lugar (D-11, F-56), painel de
filtros sempre aberto (B-03, confirmado), dois logins/setups divergentes
(A-05, média). Alto só onde é a tela principal de trabalho; o resto pede
screenshot com dados sintéticos realistas em cofre temporário antes de virar decisão de produto. Conforme:
agenda e dashboard sem fileira de cartões de estatística (A) — o excesso ali
é filtro/formulário, não contador.

**#6 — Badges (27). Sistêmico como padrão, quase nunca alto isolado.** É a
maior família de duplicação entre áreas: A-10, A-22, A-36, A-38, A-46, B-02,
C-04, D-05, D-06, D-10, D-38, E-10, E-18, F-04, F-11, F-12, F-25, F-51,
F-58, F-67, além do tema 3. Um critério resolve todos: selo só para exceção
acionável, estado normal em texto ou nada. Atenção ao inverso, que também
existe: exceção real sem destaque — prazo vencido em texto muted enquanto
"Média" ganha selo âmbar (D-21), lab fora da referência e vital anormal em
texto comum no Android (F-35). Conforme: gravando/offline com destaque forte
(A), warnings de calculadora com severidade textual (D), leituras ocultas por
padrão na auditoria (E).

**#7 — Layout shift (33). Violações localizadas, magnitude não medida.**
Blocos condicionais que empurram conteúdo e CTA (A-09, A-20, A-40, B-13,
C-08, E-19, F-30, F-62), lista que some e volta ao filtrar (C-19, D-08,
D-20), streaming que puxa a rolagem (D-27, F-59), curva sem altura reservada
no Android (F-50). Tudo inferência de código: CLS real não foi medido em
nenhuma área (§6). Conforme: shell estável durante skeleton de rota (A),
`tabular-nums` em pendências (D).

**#8 — Linha clicável e alvo (21). Violações localizadas.** Linha que só
clica no nome/título: agenda (A-37), pacientes (B-01, média verificada —
clique morto seguro, alvo principal grande), atendimentos (C-05), biblioteca
(D-13), chat/pendências (D-23), cofre nativo (E-12, média — ambiente de
validação), cards Android (F-10, F-15, F-23, F-61). Primitivas Android
abaixo de ~40dp são o tema 12. Conforme: cartão de perfil inteiro no login,
linhas da palette/nav (A), cards do hub MedCalc e sidebar de recentes (D),
botões `Action`/`IconButton` de 44dp e `Row` de 48dp no Android (F), escolhas
de largura total no modal de iniciar atendimento (C).

**#9 — Apps reais (20). Conforme na essência.** Configurações em sub-nav, QR
de pareamento, lixeira com restaurar, impressão com prévia e confirmações
digitadas seguem convenções conhecidas (E); nenhum fluxo inventado fora de
padrão foi encontrado. Desvios pontuais: aba da biblioteca fora da URL
(D-17), vista principal do MedCalc como terceiro select (D-53), paginação
Anterior/Próxima em lista mobile (F-13), datas digitadas e liga/desliga como
botão "✓" no Android (F-60, F-38), dois frames de autenticação (A-15).
Limitação: intenção de referência não está registrada no código; o julgamento
foi pela convenção resultante.

**#10 — Carregamento e estado certo (42). Sistêmico no formato; o dano real é
estado falso.** Separar as duas coisas é a principal lição da verificação:
(a) **estado falso** — erro/vazio/sem-autorização afirmados antes da resposta
(temas 1, 6, 7, 9, 14; mais C-18, D-07, D-28, E-02) — é o que sustenta alta;
(b) **formato do indicador** — skeleton genérico, spinner em vez de skeleton,
três padrões na mesma área (A-07, A-08, A-39, B-17, C-07, D-08, D-19, D-30,
E-15, F-03/F-50) — média/baixa. No Android não há skeleton nenhum
(`grep skeleton` = 0); na web há bons padrões localizados (lista de pacientes,
auditoria, pendências) que só falta estender. Conforme: erro nunca vira vazio
em pacientes/prontuário/agenda (A, B), vazio só após resposta em
atendimentos/transcrição/labs (C) e biblioteca/pendências (D), carregando/
vazio/erro distintos no Android F1/F3 (F).

## 4. Fila de correção sugerida em lotes

Ordem do guia para auditoria: remoção pura e estado falso primeiro, depois
interação, densidade estrutural e por fim formato de carregamento. Esforço
agregado é soma qualitativa dos esforços P/M/G declarados nos relatórios
(P = pequeno, M = médio, G = grande); risco é o de regressão/comportamento,
não o de esforço. IDs repetidos entre lotes aparecem só no lote onde a
correção principal acontece.

### Lote 1 — Remoção pura e estado falso (baixo risco)

Corrigir o que a tela afirma de errado e apagar selo/texto/contador que não
muda decisão. Quase tudo é remoção ou branch de estado, sem mudar fluxo.

- **Estado falso:** A-01, A-02, A-03, A-06, C-17, C-18, D-04, D-07, D-25,
  D-28, E-02 (resíduo), E-04, E-14, F-21.
- **Badge/cor no estado normal (um critério, todas as áreas):** A-10, A-22,
  A-36, A-38, A-46, B-11, C-04, C-13, D-05, D-06, D-10, D-21, D-38, E-10,
  E-18, F-04, F-11, F-12, F-16, F-25, F-51 (truncar + selo), F-58.
- **Texto extra e copy literal:** A-12, A-16, A-28, A-32, A-47, A-49, B-04,
  B-06, B-12, B-14, B-18, B-21, C-06, C-12, D-15, D-31, D-32, D-39, D-41,
  D-42, D-48, D-49, D-50, E-06 (priorizar "Cloud ZDR"), E-07 (identificação
  humana de conflitos), E-17, E-21, E-26, E-32, F-06, F-07, F-14, F-27,
  F-33, F-43, F-49, F-54 (diff legível de conflitos), F-57, F-64, F-69.
- **Esforço agregado:** predominância de P; os M são D-04, E-04, E-07, F-21,
  F-51, F-54. No conjunto, o lote de maior retorno por esforço da auditoria.
- **Risco:** baixo. Cuidado único: não apagar negativo clínico explícito
  (tema 3 mantém o texto, tira o selo) nem texto de consequência irreversível.

### Lote 2 — Interação: modais, linha clicável, alvos

Mexer em primitivas e fluxo; exige teste de teclado, foco e toque.

- **Primitivas Android:** F-01, F-02, F-09, F-17, F-18, F-22, F-48, F-53
  (SelectField inline, confirmação como estado do diálogo, 44dp).
- **Modal aninhado e descarte na web:** A-35, B-05, B-15, C-01, C-16, C-20,
  D-01, D-02, D-22, D-34, D-37, D-46, E-22.
- **Linha inteira clicável e alvos:** A-29, A-37, A-44, B-01, B-19, C-05,
  C-15, D-13, D-23, D-52, E-12, F-10, F-15, F-23, F-61.
- **Esforço agregado:** M no conjunto (primitivas são M cada, com efeito em
  dezenas de telas; linhas clicáveis são P/M por lista).
- **Risco:** médio. Regressão típica é foco/Esc e clique em ação secundária
  disparando navegação; testar os dois em cada lista convertida.

### Lote 3 — Densidade estrutural: resumo, consulta, configurações, Android

Decisão de produto, não só de código: pede screenshot antes/depois com dados
sintéticos realistas e, onde a densidade percebida é hipótese (B-16),
validação em tela antes de cortar.

- **Consulta e resumo:** B-03, B-10, B-16, C-02, C-03, C-09, C-10, C-11,
  F-19, F-20, F-24, F-31, F-32, F-39, F-40, F-45.
- **Configurações e biblioteca:** D-11, D-12, D-17, D-24, D-35, D-40, D-53,
  E-05, E-08, E-09, E-16, E-24, E-28, E-29, E-33, F-08, F-36, F-52, F-55,
  F-56, F-66, F-68, F-70, F-73.
- **Duplicação de fluxo:** A-05, A-11, A-15, A-17, A-19, A-21, B-23, D-44,
  D-47, F-37, F-71, F-72.
- **Esforço agregado:** o maior dos quatro lotes; vários G/M (C-02, E-05,
  F-19). Fatiar por tela, uma decisão por PR.
- **Risco:** médio-alto. Cortar painel que alguém usa para decidir é o erro
  possível; por isso screenshot e a pergunta do guia ("que decisão depende
  disto, nesta tela, agora?") antes de remover.

### Lote 4 — Carregamento: um skeleton por formato, sem salto

Formato do indicador e espaço reservado. O estado falso já saiu no lote 1;
aqui é polimento sistêmico, por último na ordem do guia.

- **Skeleton único por formato:** A-07, A-08, A-13, A-39, B-08, B-17, B-24,
  C-07, C-19, D-08, D-19, D-20, D-29, D-30, E-15, E-20, E-27, F-03, F-50,
  F-63.
- **Espaço reservado / sem empurrar CTA:** A-09, A-20, A-34, A-40, B-13,
  C-08, D-27, D-36, D-43, E-19, E-39, F-30, F-46, F-59, F-62.
- **Feedback de sucesso/erro consistente:** A-18, A-23, A-24, A-27, A-50,
  D-14, D-16, D-18, D-26, E-23, E-30, E-31, F-34, F-41, F-44.
- **Esforço agregado:** M (um componente de skeleton por formato resolve a
  família; o resto é P por tela).
- **Risco:** baixo. Medir com rede/CPU limitadas antes/depois; sem medição,
  não afirmar ganho de CLS.

Fora dos lotes, por serem refutados: D-03, E-01 e D-09 — nenhuma correção
derivada deles deve entrar em backlog. E-03, E-10 e E-11 desceram para baixa;
o resíduo real de E-03 (erro de mutação de inatividade sem exibição) cabe no
lote 4 como feedback.

## 5. Tabela de cobertura

Severidade "alta verificada" é a que sobreviveu à verificação adversarial;
média/baixa são as contagens originais dos relatórios (a amostra sugere que
~metade sustenta a severidade — §6). Os 28 altos rebaixados e os 2 refutados
não são somados às colunas de média/baixa originais (os vereditos individuais
estão no apêndice §7).

| Área                                                      | Estados declarados             | Achados | Alta verificada                  | Média (original) | Baixa (original) | Relatório                                                                                                    |
| --------------------------------------------------------- | ------------------------------ | ------- | -------------------------------- | ---------------- | ---------------- | ------------------------------------------------------------------------------------------------------------ |
| A — Shell, auth, dashboard, agenda (web)                  | 112 agrupados (~130 distintos) | 50      | 4 (A-01, A-02, A-03, A-06)       | 28               | 14               | [A-shell-auth-dashboard-agenda.md](auditoria-ui-2026-12-24/achados/A-shell-auth-dashboard-agenda.md)         |
| B — Pacientes e prontuário (web)                          | 60                             | 25      | 1 (B-11)                         | 13               | 9                | [B-pacientes-prontuario.md](auditoria-ui-2026-12-24/achados/B-pacientes-prontuario.md)                       |
| C — Consulta e documentos (web)                           | 78                             | 20      | 1 (C-02)                         | 12               | 5                | [C-consulta-documentos.md](auditoria-ui-2026-12-24/achados/C-consulta-documentos.md)                         |
| D — Biblioteca, assistente, pendências, MedCalc (web)     | 46 grupos (151 folhas MedCalc) | 53      | 2 (D-02, D-04)                   | 30               | 16               | [D-biblioteca-assistente-medcalc.md](auditoria-ui-2026-12-24/achados/D-biblioteca-assistente-medcalc.md)     |
| E — Configurações, impressão, captura, cofre nativo (web) | ~238                           | 39      | 3 (E-04, E-05, E-07)             | 19               | 8                | [E-configuracoes-impressao-captura.md](auditoria-ui-2026-12-24/achados/E-configuracoes-impressao-captura.md) |
| F — Android                                               | 267                            | 73      | 12 IDs / 9 problemas únicos      | 40               | 13               | [F-android.md](auditoria-ui-2026-12-24/achados/F-android.md)                                                 |
| **Total (soma das contagens declaradas)**                 | **801**                        | **260** | **23 IDs / 18 problemas únicos** | **142**          | **65**           | Verificação: [H-verificacao-adversarial.md](auditoria-ui-2026-12-24/achados/H-verificacao-adversarial.md)    |

## 6. Limitações honestas

- **Só código, nenhuma renderização.** CLS real, duração de flashes, posição
  do CTA com rede lenta, contraste em dark mode, foco visível renderizado e
  tamanhos reais de toque não foram medidos em nenhuma área. Achados de #7 e
  parte dos de #10 são inferência estrutural, não medição.
- **Hardware e ambiente não exercitados:** aparelho Android real (fontScale,
  larguras, voltar com Modals empilhados, câmera/microfone, impressão/QR),
  Electron desktop (overlay, área arrastável), cofre managed, bridge nativa,
  certificado Windows real, handoff do Google e leitura de QR. Estados que
  dependem de ambiente foram auditados pelo código que os implementa.
- **Volume real de dados desconhecido.** Frequência de badges, tamanho de
  listas, proporção validado×referência, uso de filtros e densidade percebida
  (B-16, F-20, E-05) dependem de dados de clínica e de uso; o código diz o
  teto, não o típico. Vários achados de densidade são hipótese a validar com
  screenshot e dados sintéticos realistas antes de virar corte.
- **Médios e baixos não verificados adversarialmente.** Só 12 médios foram
  amostrados; metade sustentou a severidade, 5 desceram e 1 caiu. Aplicando a
  proporção ao restante, boa parte dos 142 médios e 65 baixos provavelmente
  está inflada em um nível — e pode haver outro E-14 subestimado escondido.
  Trate média/baixa como candidatos ordenados, não como fila calibrada.
- **Conteúdo dinâmico fora do snapshot:** texto de `error.message` do
  servidor, resposta do assistente em markdown, metadados individuais das 151
  calculadoras e conteúdo vindo de catálogo/servidor não foram auditados
  contra #2/#4; a severidade de D-16/D-26/E-23 depende disso.
- **`app-ui-graph.md` defasado em pontos citados:** não há alerts popover no
  shell e arquivos foram reorganizados (área A seguiu o código, não o mapa);
  a área D usou o mapa como apoio. Quem for corrigir deve confiar no código
  em `bad2f74`, não no mapa.
- **Contagens de estados não são comparáveis entre áreas** (métodos
  diferentes, primitivas repetidas no F, folhas MedCalc no D). A soma de 801
  é soma das contagens declaradas, não total de estados únicos do app.
- **#9 julgado pela convenção resultante:** sem registro no código de quais
  apps reais inspiraram cada fluxo, "estudar apps reais" foi avaliado pelo
  padrão final, não pelo processo.

## 7. Apêndice — índice de todos os achados

Severidade final onde houve veredito da verificação adversarial (53 altos +
12 médios amostrados = 65); nos demais, severidade original do relatório da
área, marcada como não verificada. Título resumido; evidência, justificativa
e correção estão no relatório da área.

### Área A — Shell, auth, dashboard e agenda (web)

| ID   | Achado                                                                                | Severidade final                    |
| ---- | ------------------------------------------------------------------------------------- | ----------------------------------- |
| A-01 | Login (clínico e nativo), erro ao carregar perfis/setup                               | alta (confirmado c/ ressalva)       |
| A-02 | Gate, erro de sessão                                                                  | alta (confirmado c/ ressalva)       |
| A-03 | Onboarding do cofre, senha do perfil = senha mestra sem avisar                        | alta (confirmado)                   |
| A-04 | Cofre, becos sem ação: metadados ausentes e ambiente managed                          | média (rebaixado de alta)           |
| A-05 | Dois logins e dois setups divergentes (clínico × nativo)                              | média (rebaixado de alta)           |
| A-06 | Shell clínico, bloquear sessão/trancar cofre sem feedback de erro                     | alta (confirmado c/ ressalva)       |
| A-07 | Entrada no app: 3–4 telas de loading em sequência                                     | baixa (rebaixado de média; amostra) |
| A-08 | `PageSkeleton` genérico de 2 painéis para toda rota                                   | baixa (rebaixado de média; amostra) |
| A-09 | Login, botão Google aparece tarde e empurra o formulário                              | média (original, não verificada)    |
| A-10 | Popover de status: badge para o estado normal e tudo dito 3×                          | média (original, não verificada)    |
| A-11 | Shell, mesma ação em 3 lugares                                                        | média (original, não verificada)    |
| A-12 | Palette promete "guias e dicas", abre "Ajuda rápida"; ajuda é parede de texto         | média (original, não verificada)    |
| A-13 | Palette, buscando duplicado, vazio prematuro e erro sem retry                         | média (original, não verificada)    |
| A-14 | Palette, hover e seleção por teclado divergem                                         | média (original, não verificada)    |
| A-15 | Dois frames de autenticação para o mesmo fluxo                                        | média (original, não verificada)    |
| A-16 | Cofre, jargão de implementação na cara do clínico                                     | média (original, não verificada)    |
| A-17 | Onboarding do cofre: tudo numa tela, auto-desbloqueio pré-marcado                     | média (original, não verificada)    |
| A-18 | Erros crus do servidor exibidos ao usuário                                            | média (original, não verificada)    |
| A-19 | MedCalc e impressão sem lock/status/ajuda                                             | média (original, não verificada)    |
| A-20 | Header, rótulo de status muda de largura e empurra os botões                          | média (original, não verificada)    |
| A-21 | Pareamento, dois caminhos ao mesmo tempo e botão morto sem explicação                 | média (original, não verificada)    |
| A-22 | Badges de rota coloridos por provedor em três telas                                   | média (original, não verificada)    |
| A-23 | Modal QR, token expirado continua exibido como válido                                 | média (original, não verificada)    |
| A-24 | Gate offline, botão "Reconectar" que não pode funcionar offline                       | média (original, não verificada)    |
| A-25 | Cor decorativa: avatar por hash e ponto de conexão só-cor                             | baixa (original, não verificada)    |
| A-26 | Setup, regras escondidas e sem caminho de volta                                       | baixa (original, não verificada)    |
| A-27 | Pending inconsistente nos botões de entrada/confirmação                               | baixa (original, não verificada)    |
| A-28 | ConfirmDialog, padrão "Confirmar" e foco no confirmar                                 | baixa (original, não verificada)    |
| A-29 | Alvos de clique abaixo de ~40px em largura de tablet                                  | baixa (original, não verificada)    |
| A-30 | Título repete o nome já visível; saudação com o primeiro perfil                       | baixa (original, não verificada)    |
| A-31 | Plumbing morto e espaço vazio para viewer                                             | baixa (original, não verificada)    |
| A-32 | Vocabulário inconsistente para a mesma ação                                           | baixa (original, não verificada)    |
| A-33 | NotFound duplicado e copy vaga                                                        | baixa (original, não verificada)    |
| A-34 | Animação de entrada em toda navegação/diálogo                                         | baixa (original, não verificada)    |
| A-35 | Novo agendamento, cadastro de paciente abre drawer sobre drawer                       | média (rebaixado de alta)           |
| A-36 | Badge de status em toda linha da agenda/dashboard                                     | média (rebaixado de alta)           |
| A-37 | Linha da agenda/dashboard não é clicável, só o nome                                   | média (original, não verificada)    |
| A-38 | Chips do calendário coloridos por status, sem texto de status                         | média (original, não verificada)    |
| A-39 | Loading com formato errado: skeleton de lista no calendário, bloco único no dashboard | média (original, não verificada)    |
| A-40 | Banner de onboarding e blocos Google entram empurrando o conteúdo                     | média (original, não verificada)    |
| A-41 | Dashboard com formulário permanente e dois CTAs primários                             | média (original, não verificada)    |
| A-42 | Filtros de status com contagem na fila de hoje                                        | média (original, não verificada)    |
| A-43 | Agenda: barra de filtros e três ações sempre visíveis                                 | média (original, não verificada)    |
| A-44 | Até 4 botões secundários iguais por linha                                             | média (original, não verificada)    |
| A-45 | Drawer de novo agendamento com 11 campos e 3 textos livres                            | média (original, não verificada)    |
| A-46 | Waitlist: badge em todo item e até 3 botões por item                                  | média (original, não verificada)    |
| A-47 | Texto extra e contagem com "(s)"                                                      | baixa (original, não verificada)    |
| A-48 | "Sem motivo informado" e metadados empilhados em toda linha                           | baixa (original, não verificada)    |
| A-49 | Copy vaga em ações da agenda                                                          | baixa (original, não verificada)    |
| A-50 | Sucesso sem confirmação visível ao agendar                                            | baixa (original, não verificada)    |

### Área B — Pacientes e prontuário (web)

| ID   | Achado                                                                                                                 | Severidade final                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| B-01 | Linha da lista não é clicável inteira, mas o hover finge que é                                                         | média (rebaixado de alta)           |
| B-02 | Grupos têm cor arbitrária e viram badge colorido em toda linha                                                         | baixa (rebaixado de média; amostra) |
| B-03 | Painel de filtros sempre aberto com três fileiras                                                                      | média (confirmado; amostra)         |
| B-04 | Cabeçalho decorativo: ícone em caixa colorida + contagem                                                               | baixa (original, não verificada)    |
| B-05 | Confirmação de remover grupo abre modal sobre o modal de editar grupo                                                  | média (original, não verificada)    |
| B-06 | Campo "Descrição" do grupo é coletado e nunca exibido                                                                  | baixa (original, não verificada)    |
| B-07 | Dialogs sem botão Cancelar (só o X do cabeçalho)                                                                       | baixa (original, não verificada)    |
| B-08 | Carregamento inconsistente na lista: skeleton bom, mas total zerado, contagens "–" e lista antiga sem sinal de refetch | média (original, não verificada)    |
| B-09 | Copy e duplicação na lista: "Anterior/Próxima" sem objeto e "Abrir prontuário" duplicado                               | baixa (original, não verificada)    |
| B-10 | Drawer de cadastro carrega opcionais demais e botão desabilitado sem explicação                                        | média (original, não verificada)    |
| B-11 | Quatro chips de segurança sempre visíveis, coloridos, mesmo vazios; idade em badge azul                                | alta (confirmado c/ ressalva)       |
| B-12 | CTAs do header com jargão e verbo sem objeto                                                                           | média (original, não verificada)    |
| B-13 | Faixa de segurança/mensagens empurra o conteúdo e não acompanha a rolagem                                              | média (original, não verificada)    |
| B-14 | Dialog Adicionar segurança com rótulos verbosos e "Salvar" genérico                                                    | baixa (original, não verificada)    |
| B-15 | Ctrl+K abre o Omni por cima de outro modal já aberto                                                                   | média (original, não verificada)    |
| B-16 | Resumo é um segundo prontuário: 7 painéis, atalhos e duplicações                                                       | média (rebaixado de alta)           |
| B-17 | "Carregando…" em texto por seção, sem skeleton, com salto de altura                                                    | média (original, não verificada)    |
| B-18 | Descrições de seção que repetem o título e painel dentro de painel                                                     | média (original, não verificada)    |
| B-19 | Linhas de prévia não são clicáveis; só linkzinho de texto no fim                                                       | média (original, não verificada)    |
| B-20 | Badge em todo card da linha do tempo e em todo item de segurança                                                       | média (original, não verificada)    |
| B-21 | Rótulos vagos recorrentes: "Mostrar mais", "Gerenciar…", "Resolver", "Salvar"                                          | baixa (original, não verificada)    |
| B-22 | Síntese por IA com dois botões quase iguais e avisos repetidos                                                         | baixa (original, não verificada)    |
| B-23 | Cadastro duplicado em dois painéis e três modelos de salvar                                                            | média (original, não verificada)    |
| B-24 | Perfil ampliado pisca vazio antes de carregar                                                                          | baixa (original, não verificada)    |
| B-25 | Convenções divergentes dentro da área                                                                                  | baixa (original, não verificada)    |

### Área C — Consulta e documentos (web)

| ID   | Achado                                                        | Severidade final                        |
| ---- | ------------------------------------------------------------- | --------------------------------------- |
| C-01 | Modal dentro de modal na entrega ao paciente                  | média (rebaixado de alta)               |
| C-02 | Workspace com três navegações e superfícies simultâneas       | alta (confirmado c/ ressalva)           |
| C-03 | Painel de Receitas: aviso longo e atalhos antes do formulário | média (confirmado c/ ressalva; amostra) |
| C-04 | Badges para estado normal e contagem                          | média (confirmado c/ ressalva; amostra) |
| C-05 | Linha de atendimento só clicável no título                    | média (original, não verificada)        |
| C-06 | Texto que repete o título ou explica o óbvio                  | média (original, não verificada)        |
| C-07 | Três padrões de carregamento na mesma área                    | média (original, não verificada)        |
| C-08 | Blocos condicionais empurram o conteúdo e o CTA               | média (original, não verificada)        |
| C-09 | Editor com densidade de processador de texto                  | média (original, não verificada)        |
| C-10 | Sidebar de IA: 4 ações + 2 painéis sempre abertos             | média (original, não verificada)        |
| C-11 | Modal de iniciar atendimento com 7 campos                     | média (original, não verificada)        |
| C-12 | Copy que promete o que o clique não faz                       | média (original, não verificada)        |
| C-13 | Cor como código em campos de prescrição e conclusão           | baixa (original, não verificada)        |
| C-14 | Seletor de papel clínico em cada trecho transcrito            | baixa (original, não verificada)        |
| C-15 | Histórico de documentos como cards grandes não clicáveis      | baixa (original, não verificada)        |
| C-16 | Duas confirmações para o mesmo tipo de descarte               | baixa (original, não verificada)        |
| C-17 | Busca de atendimentos só procura no mês exibido, sem dizer    | média (rebaixado de alta)               |
| C-18 | Erro da lista com cara de vazio; falhas silenciosas           | média (original, não verificada)        |
| C-19 | Trocar mês/busca apaga a lista e volta ao skeleton            | média (original, não verificada)        |
| C-20 | Lixeira: confirmação modal para ação reversível, sem Desfazer | baixa (original, não verificada)        |

### Área D — Biblioteca, assistente, pendências e MedCalc (web)

| ID   | Achado                                   | Severidade final                        |
| ---- | ---------------------------------------- | --------------------------------------- |
| D-01 | Modelos, modal do editor/prévia          | média (rebaixado de alta)               |
| D-02 | Todos os editores em modal da biblioteca | alta (confirmado)                       |
| D-03 | `/chat` e `/chat/list`, gate             | refutado                                |
| D-04 | `/chat` vinculado a consulta             | alta (confirmado c/ ressalva)           |
| D-05 | `/pending`, lista                        | média (rebaixado de alta)               |
| D-06 | Hub MedCalc, todos os cards              | média (rebaixado de alta)               |
| D-07 | Hub e busca rápida MedCalc               | média (rebaixado de alta)               |
| D-08 | Biblioteca, carregamento                 | média (confirmado c/ ressalva; amostra) |
| D-09 | Biblioteca, permissão                    | refutado (amostra)                      |
| D-10 | Protocolos Rx                            | média (original, não verificada)        |
| D-11 | `/library` visão geral                   | média (original, não verificada)        |
| D-12 | Prompts                                  | média (original, não verificada)        |
| D-13 | Biblioteca, cards                        | média (original, não verificada)        |
| D-14 | Biblioteca, vazios                       | média (original, não verificada)        |
| D-15 | Biblioteca, copy                         | média (original, não verificada)        |
| D-16 | Biblioteca, erro                         | média (original, não verificada)        |
| D-17 | Biblioteca, navegação                    | média (original, não verificada)        |
| D-18 | Biblioteca, sucesso                      | média (original, não verificada)        |
| D-19 | Assistente/pendências, loading           | média (original, não verificada)        |
| D-20 | Busca `/chat/list` e `/pending`          | média (original, não verificada)        |
| D-21 | `/pending`, prazo vencido                | média (original, não verificada)        |
| D-22 | `/pending`, concluir/lixeira             | média (original, não verificada)        |
| D-23 | Linhas `/chat/list` e `/pending`         | média (original, não verificada)        |
| D-24 | `/chat`, hero+composer                   | média (original, não verificada)        |
| D-25 | `/chat`, contexto invisível              | média (original, não verificada)        |
| D-26 | Erros crus                               | média (original, não verificada)        |
| D-27 | `/chat`, streaming                       | média (original, não verificada)        |
| D-28 | Hub/modal, favoritas/recentes            | média (original, não verificada)        |
| D-29 | `/calculators/$id`, carga                | média (original, não verificada)        |
| D-30 | MedCalc, indicadores                     | média (original, não verificada)        |
| D-31 | Suíte, descrição duplicada               | média (original, não verificada)        |
| D-32 | Calculadora simples, status ×3           | média (original, não verificada)        |
| D-33 | Simples, três caminhos ao resultado      | média (original, não verificada)        |
| D-34 | "Limpar entradas"                        | média (original, não verificada)        |
| D-35 | Transferência expandida                  | média (original, não verificada)        |
| D-36 | Modal busca rápida                       | média (original, não verificada)        |
| D-37 | Ctrl+K sobre modo paciente NIHSS         | média (original, não verificada)        |
| D-38 | Protocolos, cabeçalho                    | baixa (original, não verificada)        |
| D-39 | Biblioteca, texto repetido               | baixa (original, não verificada)        |
| D-40 | Timbrados                                | baixa (original, não verificada)        |
| D-41 | `/pending`, contadores                   | baixa (original, não verificada)        |
| D-42 | Copy vaga                                | baixa (original, não verificada)        |
| D-43 | `/chat`, notices                         | baixa (original, não verificada)        |
| D-44 | Decoração/duplicação                     | baixa (original, não verificada)        |
| D-45 | Renomear sem affordance                  | baixa (original, não verificada)        |
| D-46 | Modal nova pendência                     | baixa (original, não verificada)        |
| D-47 | Citações                                 | baixa (original, não verificada)        |
| D-48 | Documentação da calculadora              | baixa (original, não verificada)        |
| D-49 | Vocabulário MedCalc                      | baixa (original, não verificada)        |
| D-50 | About                                    | baixa (original, não verificada)        |
| D-51 | Cor decorativa nas bespoke               | baixa (original, não verificada)        |
| D-52 | Alvos pequenos                           | baixa (original, não verificada)        |
| D-53 | Favoritas/Recentes em select             | baixa (original, não verificada)        |

### Área E — Configurações, impressão, captura e cofre nativo (web)

| ID   | Achado                                                        | Severidade final                    |
| ---- | ------------------------------------------------------------- | ----------------------------------- |
| E-01 | Shell de configurações, deep-link admin                       | refutado                            |
| E-02 | `documents` e `data`                                          | média (rebaixado de alta)           |
| E-03 | `vault`                                                       | baixa (rebaixado de alta)           |
| E-04 | `data`/backup                                                 | alta (confirmado c/ ressalva)       |
| E-05 | `data` é a seção mais densa do app                            | alta (confirmado c/ ressalva)       |
| E-06 | Copy técnico sem explicação em Administração                  | média (rebaixado de alta)           |
| E-07 | Conflito do delta identificado só por UUID                    | alta (confirmado c/ ressalva)       |
| E-08 | `general` empilha 8 painéis                                   | média (rebaixado de alta)           |
| E-09 | Assinatura: catálogo de 8 métodos sempre aberto               | média (rebaixado de alta)           |
| E-10 | Auditoria: badge em 100% das linhas                           | baixa (rebaixado de alta)           |
| E-11 | Captura móvel: telemetria técnica durante a consulta          | baixa (rebaixado de alta)           |
| E-12 | Cofre nativo: só o nome é clicável                            | média (rebaixado de alta)           |
| E-13 | Cofre nativo: cadastro permanente compete com a busca         | baixa (rebaixado de média; amostra) |
| E-14 | Delta/conflitos: flash de "nenhum conflito"                   | média (confirmado; amostra)         |
| E-15 | Carregamento inconsistente                                    | média (original, não verificada)    |
| E-16 | Densidade em `ai`/`resources`/`telemetry`                     | média (original, não verificada)    |
| E-17 | Texto e status duplicados                                     | média (original, não verificada)    |
| E-18 | Badges no estado normal (além de E-10)                        | média (original, não verificada)    |
| E-19 | Layout shift com jobs e progresso                             | média (original, não verificada)    |
| E-20 | Progresso de job inconsistente                                | média (original, não verificada)    |
| E-21 | Botões vagos e disabled sem motivo                            | média (original, não verificada)    |
| E-22 | Confirmações inconsistentes                                   | média (original, não verificada)    |
| E-23 | Erro longe, genérico ou sem saída                             | média (original, não verificada)    |
| E-24 | Listas que escondem o essencial e exibem o ruído              | média (original, não verificada)    |
| E-25 | Aviso restrito e managed imprecisos                           | média (original, não verificada)    |
| E-26 | "Sessão ativa" duplica o perfil                               | média (original, não verificada)    |
| E-27 | `schedule`: horários sem loading e painel que some            | média (original, não verificada)    |
| E-28 | `access`: "Banco e rede" é metadado técnico para todos        | média (original, não verificada)    |
| E-29 | Impressão formal: painéis laterais competem com o documento   | média (original, não verificada)    |
| E-30 | Resumo impresso e acesso indisponível: erro sem saída         | média (original, não verificada)    |
| E-31 | Captura: estados terminais sem ação e botão desabilitado mudo | média (original, não verificada)    |
| E-32 | Descrições que repetem o rótulo em `general`                  | baixa (original, não verificada)    |
| E-33 | Filtros sempre abertos em listas curtas                       | baixa (original, não verificada)    |
| E-34 | Notificações: matriz sem explicação das categorias            | baixa (original, não verificada)    |
| E-35 | Captura: avisos permanentes                                   | baixa (original, não verificada)    |
| E-36 | Cofre nativo detalhe: somente leitura mal sinalizado          | baixa (original, não verificada)    |
| E-37 | Modal de macros denso                                         | baixa (original, não verificada)    |
| E-38 | Documento impresso: enfeite mínimo, mas timbrado colorido     | baixa (original, não verificada)    |
| E-39 | Sucesso que persiste e empurra                                | baixa (original, não verificada)    |

### Área F — Android (app inteiro)

| ID   | Achado                                                                                      | Severidade final                        |
| ---- | ------------------------------------------------------------------------------------------- | --------------------------------------- |
| F-01 | SelectField abre Dialog dentro de Dialog (modal aninhado sistêmico)                         | alta (confirmado c/ ressalva)           |
| F-02 | Confirmação global empilha sobre qualquer diálogo aberto                                    | alta (confirmado c/ ressalva)           |
| F-03 | Nenhum skeleton; Load é spinner + "Carregando…" e conteúdo salta                            | média (rebaixado de alta)               |
| F-04 | Badge de status em toda linha da agenda/painel, até 3 por card                              | média (rebaixado de alta)               |
| F-05 | Avatar com cor por hash do nome; badge de grupo colorido por categoria                      | baixa (rebaixado de média; amostra)     |
| F-06 | Título duplicado: header do shell + título da tela, todo dia                                | média (confirmado c/ ressalva; amostra) |
| F-07 | Subtítulos e descrições que repetem o título                                                | média (original, não verificada)        |
| F-08 | Header com até 6 alvos + drawer + bottom nav duplicando navegação                           | média (original, não verificada)        |
| F-09 | Alvos de toque abaixo de ~40dp nas primitivas de filtro/aba                                 | alta (confirmado c/ ressalva)           |
| F-10 | Card do painel: linha clicável + 2 botões, um duplicando o destino do card                  | média (original, não verificada)        |
| F-11 | Pendências: 2–3 badges por item + 3 botões por card                                         | média (original, não verificada)        |
| F-12 | Auditoria: badge de tipo em todo evento + ID cru                                            | baixa (original, não verificada)        |
| F-13 | Paginação Anterior/Próxima em lista mobile de pacientes                                     | média (original, não verificada)        |
| F-14 | Copy genérico em confirmação e pendente                                                     | média (original, não verificada)        |
| F-15 | Notificações: card não clicável, só botão "Marcar como lido"                                | baixa (original, não verificada)        |
| F-16 | Cabeçalho: quatro badges coloridos permanentes, inclusive para "sem registro"               | alta (confirmado)                       |
| F-17 | `SelectField` é um modal: todo select dentro de diálogo empilha modal sobre modal           | alta (confirmado c/ ressalva)           |
| F-18 | Confirmação de remoção empilha um terceiro diálogo sobre o editor de bloco                  | média (rebaixado de alta)               |
| F-19 | Consulta (Evolução): cinco painéis empilhados antes/durante a tarefa de evoluir             | alta (confirmado c/ ressalva)           |
| F-20 | Aba Resumo empilha resumo + vitais + segurança + labs; labs duplicados em Exames            | alta (confirmado c/ ressalva)           |
| F-21 | Sem skeleton em lugar nenhum; várias listas sem carregando/vazio (branco ou flash de vazio) | alta (confirmado)                       |
| F-22 | Alvos de toque das primitivas abaixo de ~40dp: chip 32, aba 38, segmented 36, select 40     | alta (confirmado c/ ressalva)           |
| F-23 | Nenhuma lista tem linha inteira clicável: tudo é card + botão "Abrir…"                      | média (rebaixado de alta)               |
| F-24 | Card dentro de card como padrão universal (88 `<Section>`), inclusive duplicando informação | média (original, não verificada)        |
| F-25 | Badges para estado normal em captura/microfone ("Conectado", "Conectada", "Presencial")     | média (original, não verificada)        |
| F-26 | Avatar com cor por hash do nome (4 tons decorativos)                                        | média (original, não verificada)        |
| F-27 | Avisos permanentes de rascunho privado em todos os formulários                              | média (original, não verificada)        |
| F-28 | Jargão e dado cru na tela: JSON, UUID, "ISO 8601", "Cloud ZDR", "quadros"                   | média (original, não verificada)        |
| F-29 | Botões vagos e "Cancelar" que apaga rascunho sem dizer                                      | média (original, não verificada)        |
| F-30 | Layout shift: segurança, avisos e painéis que aparecem empurrando o conteúdo                | média (original, não verificada)        |
| F-31 | Propostas IA: três geradores + seletor sempre visíveis, mesmo sem proposta                  | média (original, não verificada)        |
| F-32 | Biblioteca de prescrições e opções de emissão pesam em toda receita                         | média (original, não verificada)        |
| F-33 | Texto extra permanente: subtítulos que repetem o título e descrições óbvias                 | média (original, não verificada)        |
| F-34 | Processando invisível no botão: 261 de 268 ações sem indicador de loading                   | média (original, não verificada)        |
| F-35 | Exceção clínica sem destaque: lab fora da referência e vital anormal em texto comum         | média (original, não verificada)        |
| F-36 | Registrar lab: ~10 botões de preset em largura total + campo livre duplicado                | média (original, não verificada)        |
| F-37 | Mesmo fluxo, três padrões: conferir emissão inline, em diálogo e em tela                    | média (original, não verificada)        |
| F-38 | Datas/horas como texto livre e seletor como modal de tela cheia                             | média (original, não verificada)        |
| F-39 | Nove abas no mesmo nível e seletor de atendimentos duplicando a linha do tempo              | média (original, não verificada)        |
| F-40 | Consulta concluída: resumo sem rótulos e quatro painéis antes do conteúdo                   | média (original, não verificada)        |
| F-41 | Sucesso invisível ou inconsistente                                                          | média (original, não verificada)        |
| F-42 | Borda esquerda colorida na citação da evolução                                              | baixa (original, não verificada)        |
| F-43 | Títulos e rótulos abstratos ou truncados                                                    | baixa (original, não verificada)        |
| F-44 | Estado vazio com ícone+caixa tracejada, sem ação para resolver                              | baixa (original, não verificada)        |
| F-45 | Revisões: chips de todos os registros do paciente como seletor                              | baixa (original, não verificada)        |
| F-46 | Números que mudam de largura durante gravação                                               | baixa (original, não verificada)        |
| F-47 | Diálogo de áudio: muitas ações do mesmo peso empilhadas                                     | baixa (original, não verificada)        |
| F-48 | Modal dentro de modal no editor de modelo da biblioteca (e alerta sobre o diálogo)          | média (rebaixado de alta)               |
| F-49 | Confirmação destrutiva com botão genérico “Confirmar” em toda a frente                      | média (rebaixado de alta)               |
| F-50 | Carregamento sem skeleton: spinner + “Carregando…” em todas as listas                       | média (rebaixado de alta)               |
| F-51 | Biblioteca: até 6 badges coloridos e texto integral em cada item                            | alta (confirmado c/ ressalva)           |
| F-52 | Páginas de configuração monolíticas: tudo aberto, sempre                                    | média (rebaixado de alta)               |
| F-53 | Alvos de toque abaixo de ~40dp nas primitivas mais usadas                                   | alta (confirmado c/ ressalva)           |
| F-54 | Conflito de sincronização e restauração exibem JSON, IDs e hashes crus                      | alta (confirmado c/ ressalva)           |
| F-55 | MedCalc detalhe: moldura permanente em volta do formulário e do resultado                   | média (original, não verificada)        |
| F-56 | Biblioteca: cartões de estatística duplicam as abas logo acima                              | média (original, não verificada)        |
| F-57 | Subtítulos e avisos permanentes que repetem o título/contexto                               | média (original, não verificada)        |
| F-58 | Badge para estado normal: autor de cada mensagem, categoria/versão, “Ativa”                 | média (original, não verificada)        |
| F-59 | Assistente: streaming empurra o compositor e triplica o indicador                           | média (original, não verificada)        |
| F-60 | Padrões inventados: liga/desliga como botão “✓” e datas digitadas                           | média (original, não verificada)        |
| F-61 | Listas que não são linhas: cartão + botões para cada item                                   | média (original, não verificada)        |
| F-62 | Conteúdo que chega tarde empurra o CTA (polling e mensagens condicionais)                   | média (original, não verificada)        |
| F-63 | Estados vazios ausentes/inconsistentes e erro com cara de texto comum                       | média (original, não verificada)        |
| F-64 | Jargão de implementação como rótulo de usuário                                              | média (original, não verificada)        |
| F-65 | Interruptores sem descrição justamente onde o efeito não é dedutível                        | média (original, não verificada)        |
| F-66 | Vários botões primários competindo na mesma página                                          | média (original, não verificada)        |
| F-67 | Resultado: todas as métricas com a mesma superfície de tom                                  | média (original, não verificada)        |
| F-68 | Editor da biblioteca: diálogo gigante com salvar no fim da rolagem                          | média (original, não verificada)        |
| F-69 | Botões sem objeto: “Nova”, “Criar”, “Salvar”, “Mostrar mais”, “Ocultar”                     | baixa (original, não verificada)        |
| F-70 | Hub MedCalc: três filtros simultâneos e favoritas de sessão sem aviso                       | baixa (original, não verificada)        |
| F-71 | Curva: mesmos dados três vezes e legenda que esconde sem dizer                              | baixa (original, não verificada)        |
| F-72 | Busca inconsistente entre telas e seletor com seta de navegação                             | baixa (original, não verificada)        |
| F-73 | Agrupamento e metadado duplicados em configurações/resultado                                | baixa (original, não verificada)        |

## Anexo — Screenshots dos estados principais (frente G)

O app foi executado localmente a partir do snapshot `bad2f74`, com cofre
sintético temporário e uma paciente sintética, reusando os helpers de
`quality/e2e/`. Foram capturados **73 screenshots** (desktop 1440×900, mobile 390×844 e
dark mode). **Os screenshots não foram commitados neste repositório**
(binários pesados); os nomes de arquivo citados abaixo referem-se à captura
original, e a lista completa dos estados capturados está em
[auditoria-ui-2026-12-24/achados/G-screenshots.md](auditoria-ui-2026-12-24/achados/G-screenshots.md). Estados cobertos: gate/setup/login
(inclusive senha errada e sessão bloqueada), dashboard vazio e com dados,
agenda em dia/semana/mês e novo agendamento, pacientes, atendimentos,
biblioteca e prompts, chat e lista, pendências, MedCalc (hub, calculadora
real e about), configurações, auditoria, cofre, command palette, menu Novo,
modal de novo paciente, todas as abas do prontuário carregadas, atendimento
iniciado e Omni aberto. Detalhe da captura original e roteiro de recriação com o
fixture sintético do repositório no relatório da frente G citado acima.

Confirmações visuais relevantes:

- **Não há skeleton no carregamento inicial:** reload com API atrasada mostra
  página branca vazia (`screenshots/34-carregamento.png`); abas do prontuário
  mostram spinner + texto "Carregando seção do prontuário..." antes das
  versões carregadas (`24`–`28` vs. `80`–`87`). Reforça os achados de #10.
- **B-11 confirmado na tela:** o cabeçalho do prontuário exibe os 4 chips de
  segurança coloridos mesmo vazios ("Alergias: sem registro" em vermelho) e a
  idade em badge azul (`screenshots/80-prontuario-resumo-carregado.png`).
- **B-16/C-02 confirmados na tela:** a aba Resumo empilha nav de atalhos e
  painéis duplicando outras abas; a Consulta mostra três navegações
  simultâneas (abas do prontuário, etapas Evolução/Condutas/Revisar e abas de
  documento) mais condutas rápidas laterais
  (`screenshots/88-atendimento-iniciado.png`).

Não alcançados visualmente: pareamento, captura móvel/QR, impressão (exige
documento emitido), chat/transcrição/IA ativos (sem provedor no ambiente),
assinatura digital, backup/restauração, Android e Electron. Os estados
capturados estão majoritariamente vazios (1 paciente sintética); densidade
com volume realista de dados sintéticos continua não medida.
