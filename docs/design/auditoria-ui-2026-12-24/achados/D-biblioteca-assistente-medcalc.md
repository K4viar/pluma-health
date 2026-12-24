# Auditoria de UI — Área D: Biblioteca, assistente, pendências e MedCalc

- Snapshot: branch `dev`, commit `bad2f74` (24/12/2026), em `repo/` (somente leitura; nenhum código alterado).
- Régua: `guia-ui-unslop.md`, regras #1–#10. Segurança clínica vence estética: alerta clínico legítimo (alergia, valor crítico, resultado de calculadora, "revise antes de aplicar") não é contado como decoração.
- Método: leitura integral dos arquivos das três frentes + mapa `docs/architecture/app-ui-graph.md`. Achados de severidade alta conferidos manualmente no código pelo coordenador.
- Contagem: **46 grupos de estado enumerados** (24 biblioteca + 16 assistente/pendências + 6 tipos de tela MedCalc), cobrindo **151 folhas calculadoras** (ver §1.3). **53 achados: 7 alta, 30 média, 16 baixa.** IDs D-01…D-53; entre parênteses, o ID da frente (L=biblioteca, A=assistente/pendências, M=MedCalc).

Abreviações: `LIB/` = `apps/web/src/features/library/` · `AP` = `assistant/assistant-page.tsx` · `ACP` = `assistant/assistant-chat-panel.tsx` · `PP` = `pending/pending-page.tsx` · `NP` = `pending/new-pending.tsx`. Demais caminhos relativos à raiz do repo.

---

## 1. Estados enumerados

### 1.1 Biblioteca — `/library`, `/library/prompts` (24 grupos)

| Rota × aba/seção × modal | Carregando | Vazio | Erro | Sucesso | Sem permissão |
|---|---|---|---|---|---|
| Ambas as rotas (chunk) | `PageSkeleton` genérico (`router.tsx:184-194,458-460`) | — | Sem boundary próprio no trecho auditado | Conteúdo | — |
| `/library` › Visão geral (5 cards) | `LoadingNotice` acima dos cards, que já renderizam sem contagem (`LIB/library-hub-page.tsx:195-248`) | Sem vazio: "0 itens" (`:236-240`) | `LibraryError` acima; cards sem contagem (`:195,199-248`) | Contagens e padrão nos cards; protocolos nunca têm contagem (`:201-243`) | Menu "Criar" some sem escrita (`:133-159`) |
| `/library` › troca de aba (chunk) | `LoadingNotice` "Carregando seção…" (`hub:183-192`) | — | Alerta + "Recarregar a página" (`components/lazy-section.tsx:38-66`) | Seção montada | Aba acessível; ações gateadas |
| `/library` › menu "Criar" (dropdown) | — | — | Falha de chunk → `LazySection` | Abre seção com editor de criação (`hub:145-157`) | Oculto sem `clinical:write` (`LIB/library-controls.tsx:20-29`) |
| Protocolos Rx › lista + leitor | `ListSkeleton rows={6}` (`LIB/rx-protocols-section.tsx:181-184`) | `EmptyState` de filtros (`:191-194`) | `role=alert` com `error.message`, sem retry (`:185-190`) | Leitor do 1º/selecionado; copiar → toast; favorito silencioso (`:61-83,251-283`) | Sem gate; favoritos locais (`:39`) |
| Protocolos Rx › leitor (referência, red flags, esquemas, anotações, quarentena, auditoria) | — | Blocos só se houver conteúdo (`:345-498`) | — | `<details>` recolhidos (`:422-434,460-498`) | Idem |
| Modelos › lista (busca/categoria/especialidade/ordenar/favoritos/lixeira) | `LoadingNotice`; filtrar substitui a lista (`LIB/templates-section.tsx:93-101,174-176`) | "Nenhum modelo encontrado." (`:176`) | `LibraryError` (`:174`) | Cards; favorito/padrão/escopo/restaurar silenciosos (`:189-283`) | Sem escrita: sem criar/estrela/ações; editar só dono/admin (`:112,179,189,245-281`) |
| Modelos › modal Visualizar | — | — | — | Editor somente leitura (`templates:289-293,315-325`) | Também sem escrita |
| Modelos › modal Novo/Editar (rich × seções, variáveis, campos IA) | Salvar desabilitado inválido/pendente, sem "Salvando…" (`:383-385,705-707`) | Sem conteúdo ⇒ desabilitado sem explicação (`:374-385`) | `LibraryError` no rodapé; alerta de campos IA (`:610-614,704`) | Fecha + invalida, sem toast (`:452-463`) | Só `canWrite` (`:294-302`) |
| Modelos › modal Macros (dentro do editor e da prévia) | — | Lista + formulário (`components/clinical-editor-macros-dialog.tsx:130-211`) | `role=alert`; restaurar padrões inline (`:234-252`) | `output` "Macro salva." (`:37,57,101,247`) | Quem abriu o editor/prévia |
| Todas as seções › modal de remoção | Botões desabilitados na escrita (`LIB/library-controls.tsx:143-157`) | — | `LibraryError` no modal (`:145`) | Fecha + invalida, sem toast (`:154`) | Botão que abre já gateado |
| Timbrados › lista com prévia inline | `LoadingNotice` (`LIB/letterheads-section.tsx:75-77`) | "Nenhum timbrado cadastrado." (`:77`) | `LibraryError` (`:75`) | Prévia completa em cada card (`:93,140-165`) | Criar `canWrite`; editar/padrão/remover só `manage` (`:71-114`) |
| Timbrados › modal Criar/Editar (logo, cor, margem, prévia) | Salvar desabilitado lendo logo/pendente/inválido (`:311-316`) | Sem logo: "Nenhum arquivo selecionado" (`:261-267`) | Erro de tipo/tamanho/leitura (`:196-210,310`) | Fecha + invalida (`:225-229`) | Só `canWrite` |
| Prompts (aba e `/library/prompts`, mesmo componente) › lista + starters + lixeira | `LoadingNotice`; busca esvazia a lista (`LIB/prompts-section.tsx:63-67,109-111`) | "Nenhum prompt encontrado." (`:111`) | `LibraryError` (`:109`) | Cards; texto em `<details>`; "Usar no Assistente Clínico" → `/chat?promptId=` (`:122-147`) | Criar/starters/usar `canWrite`; editar/lixeira `canManage` (`:72-170`) |
| Prompts › modal Criar/Editar | Salvar desabilitado inválido/pendente (`:264-269`) | Vazio ⇒ desabilitado sem explicação | `LibraryError` (`:263`) | Fecha + invalida (`:232-235`) | Só `canWrite` |
| Memórias (subseção de Prompts) › lista | `LoadingNotice` (`LIB/memories-section.tsx:45-47`) | "Nenhuma instrução cadastrada." (`:47`) | `LibraryError` (`:45`) | Ativa/Inativa em texto; toggle silencioso (`:51-70`) | Criar `canWrite`; ações `canManage` |
| Memórias › modal Nova/Editar | Salvar desabilitado (`:159-164`) | Vazio ⇒ desabilitado | `LibraryError` (`:158`) | Fecha + invalida (`:126-129`) | Só `canWrite` |
| Conhecimento › "Testar busca local" | `LoadingNotice kind=search` + botão desabilitado (`LIB/knowledge-section.tsx:83-87`) | "Nenhum trecho encontrado." só após resposta (`:87`) | `LibraryError` (`:85`) | Trechos com fonte (`:88-103`) | Busca liberada sem escrita |
| Conhecimento › lista de fontes | `LoadingNotice` (`:105-107`) | "Nenhuma fonte adicionada." (`:107`) | `LibraryError` (`:105`) | Cards; **sem editar**, só remover (`:109-130`) | Adicionar `canWrite`; remover `canManage` |
| Conhecimento › modal Adicionar (arquivo/OCR/texto) | Progresso nomeado por página + "Cancelar leitura"; fechar bloqueado (`:171-195,220,275-316`) | Título/texto vazios ⇒ salvar desabilitado (`:329-334`) | Erro de arquivo/OCR; PDF escaneado oferece 2–3 OCR (`:205-214,288-307`) | `output` "N caracteres importados. Revise…" (`:200-202`); salvar fecha | Só `canWrite` |
| Modal compartilhado `LibraryDialog` | `busy` desabilita Fechar e bloqueia Esc (`LIB/library-controls.tsx:86-102`) | — | Erro é do conteúdo | Restaura foco (`:76-84`) | — |
| Sem permissão (transversal) | Sessão pendente ⇒ `canWrite=false` (D-04) | — | **Nenhuma mensagem** de sem-permissão | Ações somem; leitura permanece | `controls:20-29` |

Sem drawer em nenhum arquivo da biblioteca. Sucesso explícito (toast/`output`) só em copiar protocolo, importar conhecimento e macros; o resto é "fecha o modal / item muda / invalida".

### 1.2 Assistente e pendências — `/chat`, `/chat/list`, `/pending` (16 grupos)

| Rota / visão | Modal/painel | Estados | Evidência |
|---|---|---|---|
| `/chat`, `/chat/list` — gate | — | Sessão ausente/carregando → **nada** (`return null`); sem `clinical:write` → mensagem; **sem erro de sessão distinto** | `AP:42-52` |
| `/chat` — sidebar recentes (≤15) | — | Item ativo `aria-current`; vazio; erro cru `role=alert`; **sem carregando**; "Voltar à consulta" só com contexto | `AP:75-129` |
| `/chat` — conversa nova/vazia | — | Hero "Como posso ajudar?" + 5 quick actions toggle | `ACP:412-416,467-498` |
| `/chat` — conversa existente | — | Carregando `DotCircle`; erro cru sem retry, composer desabilitado; bolha usuário × texto puro assistente; anexos por nome; citações `<details>`; Copiar em toda mensagem | `ACP:75-141,456-466,611,685` |
| `/chat` — streaming SSE | — | Otimista + indicador nomeado + parcial + `sr-only`; "Parar geração"; cancelado → notice; erro → notice + re-leitura (nunca re-POST); sucesso limpa e navega | `ACP:241-321,504-537,671-689` |
| `/chat` — contexto paciente/consulta | — | Escopo entra no thread; **nenhum rótulo visível de paciente/consulta**; sem autorização IA → notice + `fieldset disabled` | `ACP:206-214,258-262,570-578` |
| `/chat` — sem provedor IA | — | Aviso + `AiSetupLink`, envio desabilitado; settings carregando = nenhum estado | `ACP:182-183,554-559,685` |
| `/chat` — renomear | inline | Título-botão; Salvar/Cancelar; erro → notice; **Salvar sem estado pendente** | `ACP:356-411` |
| `/chat` — arquivos | painel inline | Toggle `aria-expanded`; vazio; `<details>` nome+trecho; empurra mensagens | `ACP:417-454` |
| `/chat` — anexar + prompts | painel inline no composer | `.txt/.md`; prompts carregando/erro/vazio/lista; `promptId` inválido; anexo inválido/grande/>5; chips removíveis | `ACP:323-348,565-602,691-735` |
| `/chat` — ditado local | — | `checking`/`listening`/`unsupported`/`error` com texto | `ACP:545-553,625-654` |
| `/chat/list` — histórico | — | Busca sem debounce; ordenação; toggle Lixeira; carregando `LoadingNotice`; erro cru; vazio distinto lixeira × busca; notice único sucesso **e** erro | `AP:169-278` |
| `/chat/list` — ações por linha | inline | Renomear inline; lixeira com confirmação inline; restaurar imediato; `pending` global desabilita botões | `AP:186-210,302-406` |
| `/pending` — abas Minhas/Da minha área/Todas | — | Contador por aba (`tabular-nums`); filtro Em aberto/Concluídas; busca debounce 250 ms; variante por paciente | `PP:21-74,118-175` |
| `/pending` — lista | — | `ListSkeleton rows=5`; vazio único p/ aba/status/busca/paciente; erro com retry; erro de mutação cru sem retry; badge de prioridade sempre | `PP:176-224` |
| `/pending` — transições | sem modal/confirmação | Concluir/Reabrir/lixeira imediatos; toast **sem Desfazer**; **sem restaurar nesta tela**; sem escrita somem ações sem explicação e "pipocam" após loading | `PP:37,75-116,226-264` |
| `/pending` — nova pendência | `Dialog` único | Paciente fixo exibido; só rótulos; erro `role=alert`; "Criando…" + `fieldset disabled`; fechar bloqueado no save; fechar preenchido descarta sem aviso | `NP:46-134` |

Nenhum modal aninhado nem drawer aqui: confirmações, renomear, arquivos e anexos são inline; o único modal é nova pendência.

### 1.3 MedCalc — `/calculators`, `/calculators/about`, `/calculators/$calculatorId` (6 tipos de tela, 151 folhas)

**Layout compartilhado? Sim, em dois níveis, com 22 folhas bespoke.**

- Página: 100% passa por `CalculatorLayout` + `CalculatorDocumentation` (`features/medcalc/medcalc-calculator-page.tsx:85-106`).
- 82 apps públicos: 30 suítes, 41 `SimpleCalculatorApp` diretos, 4 `LeanQuestionnaireApp` (renderiza Simple por dentro), 7 bespoke de topo. 98 modos em suítes: 79 Simple, 2 Lean, 17 bespoke (2 delegam a Simple).
- **151 folhas; 129 (85%) via `SimpleCalculatorApp`** — mesmo grid entradas|resultado, painel, resultado e botões. Não auditadas uma a uma: varia conteúdo, não layout.
- 22 bespoke (SOFA, trauma, Apgar, IMC, bilirrubina, NIHSS, Bishop, HEART, CHA₂DS₂-VASc, HAS-BLED, QTc, fluidos pediátricos, Glasgow ×2, biometria fetal, gest-calc, dose renal, CURB-65, pneumonia, Rockall, HDA, TEV) reusam os primitivos (22/22 `CalculatorCanvas`, 21 resultado/status, 20 grid/painel/copiar). Variação real só onde há necessidade: gráficos/curvas, abas de protocolo, simulador de datas, modo paciente NIHSS, painéis por órgão. **Um shell, um formulário padrão, exceções pontuais — o problema é o que o shell repete em todas.**

| Tela | Estados |
|---|---|
| Hub | Catálogo alfabético; busca ranqueada + fuzzy "Sugestão"; filtros categoria (17) × finalidade (9) × Exibir Todas/Favoritas/Recentes; contagem; "Limpar filtros/histórico" condicionais; 3 vazios distintos; card clicável + estrela. **Sem carregando nem erro** (`medcalc-hub-page.tsx:112-286`) |
| About | Estado único estático, 3 parágrafos (`medcalc-about-page.tsx:14-43`) |
| Calculadora simples | Sem resultado (nota/inválido/aguardando confirmar rascunho); status + pendências clicáveis (≥5 campos); badge "x de y critérios"; calculando nomeado; resultado (valor, escala, métricas, breakdown, recomendações, warnings, copiar); erro com retry só em runtime; barra móvel (≥8 campos); transferência em 12 suítes (`SimpleCalculatorApp.tsx:204-629`) |
| Suíte | Seletor "Calculadora em uso" + descrição + notice; troca via `?tool=`; erro de navegação; vazio defensivo; recibo de transferência dispensável (`SuiteCalculatorApp.tsx:38-81`, `patientTransferUI.tsx:63-108`) |
| Modal busca rápida | Fechado; aberto sem query (favoritas/recentes ou instrução); com query (contagem, teclado, "— sugestão"); sem resultado + "Limpar busca"; Esc/backdrop/Fechar devolvem foco; sem carregando do fuzzy (`CalculatorQuickSearch.tsx:50-287`) |
| Página (transversais) | Chunk: "Carregando calculadora..."; erro de carga; id inválido com voltar; documentação idle/loading/ready/failed com retry; copiar idle/pending/success/error (`medcalc-calculator-page.tsx:21-52`, `CalculatorDocumentation.tsx:161-240`, `CopyButton.tsx:73-124`) |

---

## 2. Achados (ordenados por severidade)

### Alta (7)

**D-01 (L-01) · Modelos, modal do editor/prévia · #3 · M.** `ClinicalEditor` dentro de `LibraryDialog` (`LIB/templates-section.tsx:413,624-635`); botão "Macros (;)" abre `ClinicalMacrosDialog` (`components/clinical-editor.tsx:1300-1302,1329`) com `dialog.showModal()` (`components/use-dialog-focus.ts:48-50`) — segundo modal sobre o primeiro, Esc ambíguo. Correção: macros como painel inline/estado do mesmo modal quando o editor está em diálogo (ou rota própria); ocultar "Macros" na prévia somente leitura.

**D-02 (L-02) · Todos os editores em modal da biblioteca · #3 · M.** Esc/Fechar fecham direto, só `busy` bloqueia (`LIB/library-controls.tsx:90-101`); nenhum editor rastreia "sujo" (ex. `templates:352-364`; `LIB/knowledge-section.tsx:155-164,217-221` — texto de OCR se perde igual). Trabalho longo descartado sem aviso. Correção: confirmação como **estado do mesmo modal** ("Descartar alterações? [Continuar editando] [Descartar]"), só quando houver alteração.

**D-03 (A-01) · `/chat` e `/chat/list`, gate · #10 · P.** `if (!data?.user) return null;` (`AP:43-44`): carregando, erro de sessão e sessão expirada = tela em branco indistinguível. Correção: skeleton da casca carregando, erro com "Tentar novamente", manter a mensagem de sem-permissão (`AP:47-49`).

**D-04 (A-02) · `/chat` vinculado a consulta · #10/#4 · M.** Notice "sem autorização neste atendimento" renderiza sempre que `!permission` (`ACP:570-575`), e `permission` é `false` enquanto a consulta/thread ainda carrega (`lib/use-consultation-ai-choice.ts:32-35`, `ACP:206-210`): **toda abertura pisca um falso "sem autorização"** e desabilita o composer. Correção: estado "verificando autorização…" até resolver; só então a negação.

**D-05 (A-05) · `/pending`, lista · #6+#1 · P.** `priorityTone = {low:"slate", medium:"amber", high:"red"}` (`PP:26`) e badge em **toda** linha (`PP:202`); default de criação é Média (`NP:27`) — a maioria nasce com selo âmbar, estado normal vestido de exceção, 3 cores para memorizar. Correção: badge só para Alta (vermelho); Baixa/Média em texto ou nada.

**D-06 (M-01) · Hub MedCalc, todos os cards · #6+#1 · P.** Cada card renderiza todas as categorias em pílula `bg-sage-50` e finalidades em `bg-periwinkle-50` (`medcalc-hub-page.tsx:269-286`): estado normal de 100% dos itens, duas cores sem legenda competindo com o nome. Correção: remover as pílulas (categoria/finalidade já são filtros e busca); marca só para a exceção real ("Sugestão" fuzzy, já em texto).

**D-07 (M-02) · Hub e busca rápida MedCalc · #10 · P.** Fuzzy carrega assíncrono (`medcalc-hub-page.tsx:47-50`) mas resultados usam `allowsFuzzy: fuzzyReady` (`:62-69`); sem fuzzy e sem match exato → `[]` → "Nenhuma calculadora corresponde…" (`:224-231`; idem modal `CalculatorQuickSearch.tsx:50-59,276-287`). Flash de vazio proibido pela #10; induz concluir que a ferramenta não existe. Correção: enquanto `wantsFuzzy && !fuzzyReady`, estado "Buscando…"/skeleton, nunca o vazio.

### Média (30)

**D-08 (L-03) · Biblioteca, carregamento · #10 · M.** Protocolos usa skeleton (`rx:181-184`); todas as outras listas e a visão geral usam `LoadingNotice` (ícone+texto). Pior: em Modelos/Prompts filtrar substitui a lista — digitar apaga os cards e mostra "carregando" (`templates:93-101`, `prompts:63-67`). Correção: um skeleton de cards reutilizado; manter dados anteriores no refetch (`placeholderData`).

**D-09 (L-04) · Biblioteca, permissão · #7 · P.** Sessão carregando ⇒ `canWrite=false` (`controls:20-23`): "Criar"/"Novo modelo" nascem ausentes e surgem empurrando o cabeçalho; na visão geral o aviso some e os cards sobem com a contagem aparecendo dentro. Correção: distinguir carregando de sem-permissão; reservar espaço do CTA e da contagem.

**D-10 (L-05) · Protocolos Rx · #6+#1 · M.** Badge em 100% das linhas ("Validado" verde / "Referência" cinza, `rx:244-248`); leitor com cenário cinza + especialidades azuis (`:319-324`), dose verde, via azul, frequência/duração cinza (`:396-399`), keyword = badge (`:443-448`). "Validado" é o normal com selo; dose verde sugere segurança; "Referência" é cinza na lista e âmbar no leitor (`:314`) — mesma informação, duas cores. **Fica** o aviso âmbar/vermelho de referência e red flags (`:345-365`, segurança clínica). Correção: selo só na exceção; resto em texto comum.

**D-11 (L-07) · `/library` visão geral · #5 · M.** Três caminhos para o mesmo lugar: abas (`hub:161-182`) + 5 cards-estatística que só navegam às mesmas abas (`hub:199-248`) + nota/link extra p/ prompts (`hub:249-257`); "Criar" no topo duplica o criar de cada seção. Contagem não muda decisão ali. Correção: abrir direto na seção mais usada (ou só abas); apagar cards/nota/link e um caminho de criar.

**D-12 (L-08) · Prompts · #5 · M.** "Criar prompt" + 3 starters permanentes (`prompts:72-82`) + `btn-primary` "Usar no Assistente Clínico" **por card** (`:140-146`) + Memórias com seu "Nova memória" na mesma página. Correção: starters dentro do modal de criar (ou vazio); "Usar…" sem ser primário repetido; memórias como aba própria ou só na rota dedicada.

**D-13 (L-09) · Biblioteca, cards · #8+#5 · M.** `LibraryCard` é `<article>` sem clique (`controls:55-61`); abrir exige acertar o ghost "Visualizar" entre até 5 ações do mesmo peso (`templates:229-284`); em Protocolos o botão cobre só o texto (padding/borda mortos), estrela de 32px, botões `sm` com `md:min-h-7`. Correção: card/linha inteira clicável, secundárias em menu `…`, alvo ≥40px.

**D-14 (L-10) · Biblioteca, vazios · #2/#5 · P.** `EmptyState` local só aceita texto (`components/ui/primitives.tsx:177-179`) embora o primitivo suporte `action`; todo vazio é frase sem botão. Em Protocolos, "Limpar filtros" só existe na lista **não vazia** (`rx:198-217`), inalcançável quando o filtro zera (`rx:191-194`). Correção: vazio filtrado ⇒ "Limpar filtros"; vazio inicial ⇒ criar (com permissão).

**D-15 (L-12) · Biblioteca, copy · #4 · P.** "Criar" sem objeto (`hub:135-142`); escopo "Clínica" no formulário (`controls:123-125`) × "Tornar da organização" no card; botão "Favorito" que desfavorita sem `aria-pressed` (`rx:329-332`); remoção diz "Confirma a remoção?" mesmo sendo lixeira reversível; "Usar OCR local" (`knowledge:290-292`) é o caminho **servidor** — distinção de privacidade que o rótulo não entrega. Correção: um nome por conceito, verbo+objeto, OCR nomeado pelo destino real do arquivo.

**D-16 (L-13) · Biblioteca, erro · #4 · P.** `LibraryError` exibe `error.message` cru (`controls:44-53`) em todas as seções, sem "Tentar de novo" (só erro de chunk tem). Correção: "Não foi possível carregar X." + retry; detalhe técnico recolhido.

**D-17 (L-14) · Biblioteca, navegação · #9 · M.** Aba ativa é `useState`, fora da URL (`hub:103-116`): voltar/avançar e link direto não preservam a seção; nav são botões `aria-current` sem semântica de abas; Prompts+Memórias idênticos na aba e em `/library/prompts`. Correção: seção como search param/rota filha; uma só casa para prompts.

**D-18 (L-16) · Biblioteca, sucesso · #10 · P.** Salvar fecha sem confirmação; favorito/padrão/escopo/ativar/restaurar sem feedback — restaurar faz o item sumir da lixeira sem dizer para onde foi. Correção: toast curto consistente ou estado visual inequívoco nos toggles.

**D-19 (A-03) · Assistente/pendências, loading · #10 · M.** Quatro padrões: `ListSkeleton` (`PP:189-190`), `LoadingNotice` (`AP:267`), `DotCircle`+texto (`ACP:461-466,705-710`) e **nenhum** na sidebar de recentes (lista aparece e empurra o painel). Skeleton de pendências (2 linhas) não tem o formato do card real (badge+título+descrição+botões) — a troca salta (#7). Correção: um skeleton por formato; sidebar com skeleton de linhas.

**D-20 (A-04) · Busca `/chat/list` e `/pending` · #10/#7 · P.** `/chat/list`: cada tecla muda a queryKey sem debounce nem `placeholderData` — lista desmonta e volta "Carregando…" por caractere (`AP:179-184,240`). `/pending` tem debounce mas o skeleton substitui a lista ao filtrar (`PP:189-193`). Correção: debounce + manter dados anteriores nas duas.

**D-21 (A-06) · `/pending`, prazo vencido · #6 · P.** Prazo é só texto muted, sem comparação com agora (`PP:211-215`): a exceção real (vencida em aberto) sem marca, enquanto Média ganha selo âmbar (D-05). Correção: "Vencida há X" em vermelho como único selo forte — destaque clínico que fica.

**D-22 (A-07) · `/pending`, concluir/lixeira · #3 · P.** Lixeira só-ícone colada no Concluir, imediata, sem confirmação; toast sem Desfazer embora o toast suporte ação; sem restaurar nesta tela; inconsistente com o chat (confirmação inline). Correção do guia: executar + toast "Desfazer", sem modal; afastar o destrutivo do Concluir.

**D-23 (A-08) · Linhas `/chat/list` e `/pending` · #8 · M.** Só o título é link, com Renomear/Lixeira sempre visíveis em toda linha (`AP:287-341`); em pendências o único alvo é o linkzinho "Abrir prontuário" (`PP:216-224`). Correção: linha/card inteiro clicável; ações raras em menu `…`; Concluir como ação inline delimitada.

**D-24 (A-09) · `/chat`, hero+composer · #5 · M.** 5 quick actions só existem no vazio — após a 1ª mensagem não dá para trocar, mas ela continua sendo enviada (`ACP:51-57,200,476-496`); somam-se Esforço, `+`, microfone, Arquivos, "Todos os chats". Correção: quick action vira controle permanente discreto ou sai.

**D-25 (A-10) · `/chat`, contexto invisível · #4 · M.** Painel recebe `patientId`/`consultationId` mas nunca exibe de quem é o contexto; título genérico; único sinal é "Voltar à consulta" da sidebar, que some ao abrir pela lista. Risco de aplicar resposta no prontuário errado. Correção: linha de contexto no header ("Paciente: nome · Consulta em andamento"), como o modal de pendência já faz (`NP:62-66`).

**D-26 (A-11) · Erros crus · #4 · P.** `error.message` direto em `AP:109,270`, `ACP:458`, `PP:178`, `ACP:300-302`; erro no thread desabilita o composer sem retry — beco sem saída. Exceção boa: pendências (`PP:181-188`). Correção: fato+ação + retry em todos.

**D-27 (A-14) · `/chat`, streaming · #7 · M.** `scrollTop = scrollHeight` a cada delta (`ACP:236-239`): quem rolou para reler é puxado de volta a cada token; indicador muda de tamanho quando a resposta começa, empurrando o texto. Correção: auto-scroll só se já estiver no fim; caixa fixa do indicador.

**D-28 (M-03) · Hub/modal, favoritas/recentes · #10 · M.** Snapshot inicial é o marcador legado (só epoch ⇒ vazio) e o IndexedDB publica depois (`calculatorPreferences.ts:60-61,185-187`): estrela nasce apagada e acende; Favoritas mostra vazio antes de popular. Correção: estado "não carregado" distinto de vazio.

**D-29 (M-04) · `/calculators/$id`, carga · #10+#7 · M.** Fallback é uma linha "Carregando calculadora..." (`medcalc-calculator-page.tsx:21-25,94-101`) com a documentação já renderizada abaixo — quando o app chega, ela é empurrada; grid surge sem espaço reservado. Correção: skeleton no formato do shell (entradas+resultado).

**D-30 (M-05) · MedCalc, indicadores · #10 · M.** Quatro esperas: `LoadingNotice`, `DotCircle load` dentro de `CalculatorEmptyState` (caixa de "vazio" dizendo "Carregando as perguntas…", `LeanQuestionnaireApp.tsx:67-75`), `DotSquare read` na documentação, `DotCircle process` no resultado, `<output>` solto em bespoke. Correção: um componente de espera por formato; EmptyState só para vazio confirmado.

**D-31 (M-06) · Suíte, descrição duplicada · #2+#5 · P.** Cabeçalho mostra `tool.description` e o seletor de instrumento repete a mesma descrição em painel próprio (`medcalc-calculator-page.tsx:85-88`; `SuiteCalculatorApp.tsx:59-66`). Correção: descrição num lugar só; seletor = rótulo+select. O aviso "trocar limpa os dados do caso" fica, curto, junto ao select.

**D-32 (M-07) · Calculadora simples, status ×3 · #2+#5 · P.** Subtítulo genérico do painel + `CalculatorFormStatus` + nota espelhada no resultado dizem o mesmo (`SimpleCalculatorApp.tsx:88-89,227-243,594-612`); com resultado, "Atualizado automaticamente…" em todo resultado. Correção: uma fonte de status (pendências clicáveis); apagar subtítulo, nota e frase de atualização.

**D-33 (M-08) · Simples, três caminhos ao resultado · #5+#4 · P.** Resultado é automático, mas há submit primário "Conferir resultado" que só foca/valida, navegação "Ver resultado/Revisar entradas" e barra móvel — três caminhos. Correção: um por contexto (barra no móvel; nada no desktop com resultado sticky ao lado); submit real só no "Confirmar respostas" do rascunho.

**D-34 (M-09) · "Limpar entradas" · #3 · M.** Clique único zera formulário, cancela transferência e limpa o caso, sem undo nem confirmação (`SimpleCalculatorApp.tsx:442-456`), ao lado do primário. Correção: "Desfazer" (toast) ou confirmação como estado inline do botão — nunca modal novo.

**D-35 (M-10) · Transferência expandida · #5+#2 · M.** Nas 12 suítes, havendo valor aproveitável o painel ganha nota de 2 linhas + select Destino + "Confirmar e abrir" desabilitado + "Cancelar" visível sem destino (`patientTransferUI.tsx:154-242`) acima de Limpar/Conferir. Correção: recolher atrás de botão que expande inline; Cancelar só após escolher destino.

**D-36 (M-14) · Modal busca rápida · #7 · P.** `<dialog>` centralizado sem altura fixa (`CalculatorQuickSearch.tsx:140-155`): lista cresce/encolhe e "Limpar busca" aparece/some, recentralizando título e input a cada tecla. Correção: ancorar no topo, altura fixa, lista rolando dentro (command palette real, #9).

**D-37 (M-15) · Ctrl+K sobre modo paciente NIHSS · #3 · P.** Listener da busca rápida só ignora campos editáveis, sem a guarda `dialog[open]` que a palette do app já tem; modo paciente é `<dialog>` modal em tela cheia (`nihss/PatientMode.tsx:26-43`) com o layout montado atrás — Ctrl+K empilha dois modais sobre a tela que o paciente lê. Correção: mesma guarda da palette.

### Baixa (16)

**D-38 (L-06) · Protocolos, cabeçalho · #6/#5 · P.** Três badges de contagem (`rx:92-98`) duplicam os contadores dos filtros logo abaixo (`rx:104-110`). Apagar os badges.

**D-39 (L-11) · Biblioteca, texto repetido · #2 · P.** Subtítulos reescrevem o título (hub, Protocolos, Conhecimento); nota de finalidade repetida em **cada card** de modelo (`templates:215-225`) — relevante, mas basta uma vez por seção. (Descrição de Memórias e limites de importação são legítimos.)

**D-40 (L-15) · Timbrados · #5 · P.** Prévia completa em cada card da lista (`letterheads:93,140-165`) repete a do editor e alonga a página. Lista compacta; prévia no editor/detalhe ou recolhida.

**D-41 (A-12) · `/pending`, contadores · #4 · P.** Contador da aba é sempre abertas sem busca (`PP:48-65,152-154`), mesmo com "Concluídas"/busca ativos — não descreve a lista visível. Rotular "3 em aberto" ou esconder quando diverge.

**D-42 (A-13) · Copy vaga · #4 · P.** Confirmação só "Confirmar" (`AP:395`; guia pede repetir a ação); "Preparar mensagem" insere o prompt — "Inserir prompt"; "Esforço Baixo/Médio/Alto" sem consequência nomeada; hero "Como posso ajudar?" é manchete de marketing (subtítulo clínico fica).

**D-43 (A-15) · `/chat`, notices · #7 · P.** Até cinco avisos empilham acima do composer, empurrando o campo; sucesso/erro/interrompida com o mesmo visual neutro. Área com altura reservada ou um aviso por vez; erro em cor de perigo (significado único).

**D-44 (A-16) · Decoração/duplicação · #1/#5 · P.** Caixa de ícone decorativa (Pendências `PP:104-106`, hero `ACP:469-471`); "Copiar" sob toda mensagem inclusive do usuário; arquivos em três lugares. Remover caixas; Copiar só na resposta (ou hover/foco); um lugar canônico p/ arquivos.

**D-45 (A-17) · Renomear sem affordance · #9 · P.** Título do thread é botão sem sinal visual (`ACP:404-411`, só `aria-label`). Lápis discreto ou menu `…`.

**D-46 (A-18) · Modal nova pendência · #3/#4 · P.** Fechar descarta preenchido sem aviso (`NP:50-52`); opcionais (Motivo, Prazo) não marcados. Confirmação como estado do mesmo modal; sufixo "(opcional)".

**D-47 (A-19) · Citações · #5 · P.** `summary` mostra só número+tipo; título da fonte só abrindo cada uma — conferir origem clínica exige abrir todas (`ACP:101-109`). Summary = "1. {título} · {tipo}".

**D-48 (M-11) · Documentação da calculadora · #2+#5 · P.** Metadados sempre abertos, versão duplicada (seção e rodapé), status permanente, âncora para a própria seção. Recolher no `<details>` com summary literal; versão num lugar só. Conteúdo clínico (limites/fontes/disclaimer) fica.

**D-49 (M-12) · Vocabulário MedCalc · #4 · P.** "Copiar resumo" × "Copiar completo" sem dizer completo de quê; bespoke usa "Copiar resultado"; área chama "MedCalc Hub", voltar diz "Catálogo"/"Voltar às calculadoras", link promete "Sobre e privacidade" para página "Sobre o MedCalc". Um vocabulário só.

**D-50 (M-13) · About · #2+#4 · P.** Primeiro parágrafo é jargão de arquitetura (Lean 4/WebAssembly); privacidade e limites vêm depois (`medcalc-about-page.tsx:30-42`). Inverter; detalhe de motor vira uma frase ou sai.

**D-51 (M-16) · Cor decorativa nas bespoke · #1 · M.** Sistema de 8 tons aplicado a painéis neutros (sage/periwinkle/cyan `info`) sem legenda; em cinza nada se perde. Painel neutro por padrão; cor só severidade/selecionado. (O único `border-l-4`, `BhutaniMode.tsx:439`, é zona de risco com título — exceção legítima.) Resíduo #6 sem achado próprio: badge "Ausente" em todo item de trauma, "Atualização imediata" no NIHSS, badge que repete o título (Bishop, CURB-65).

**D-52 (M-17) · Alvos pequenos · #8 · P.** Estrela 36/32px, "Catálogo"/"Buscar" `min-h-8`, inputs do hub `min-h-9 md:min-h-8` — enquanto botões da calculadora são `min-h-11`. Mínimo ~40px no toque.

**D-53 (M-18) · Favoritas/Recentes em select · #9+#5 · M.** A vista principal (Todas/Favoritas/Recentes) é o terceiro select do painel de filtros (`medcalc-hub-page.tsx:185-203`), indistinguível de categoria/finalidade. Segmented control acima da lista; filtros ficam com busca+categoria+finalidade.

**Regras sem violação adicional:** #1 não tem borda esquerda colorida nem cor por índice na biblioteca (cor do timbrado é conteúdo do usuário) nem no assistente/pendências; #3, fora D-01/D-02/D-37, modais não se aninham — confirmações são inline.

---

## 3. Conformidades

1. **#3 — inline em vez de modal aninhado (assistente/pendências/MedCalc):** confirmação de lixeira e renomear são estados da linha (`AP:343-406`); arquivos/anexos são painéis inline (`ACP:431-454,691-735`); seletor de instrumento, transferência e documentação são inline/`details` (`SuiteCalculatorApp.tsx:57-81`); busca rápida fecha com Esc/backdrop e devolve foco. Exceções: D-01 e D-37.
2. **#8 — linhas/cards inteiros clicáveis onde importa:** sidebar de recentes (`AP:114-125`), cards da visão geral da biblioteca (`hub:216-233`), card do hub MedCalc com overlay e estrela separada (`medcalc-hub-page.tsx:239-267`), linha da busca rápida `min-h-11`.
3. **#6/#1 — alerta clínico como exceção, não decoração:** warnings de calculadora com severidade textual e `role=alert` só no danger; aviso de referência e "Sinais de alerta" nos protocolos Rx (`rx:345-365`); Memórias Ativa/Inativa em texto.
4. **#10/#4 — vazio só após resposta, erro com saída onde existe:** biblioteca e pendências só mostram vazio com `data.length === 0` fora do loading; pendências com skeleton, erro+retry e `tabular-nums`; streaming com estado nomeado estável e "Parar geração"; três vazios do hub com instrução; erro de documentação com retry nomeado garantindo dados mantidos; copiar com pending/success/error nomeados.
5. **#4/#2 — rótulos literais e formulário enxuto:** "Nova conversa/pendência", "Criar pendência/Criando…", "Parar geração", "Mover para a lixeira"; modal de pendência só com rótulos, zero helper text, contexto do paciente exibido; modal de remoção repete a ação no botão destrutivo, bloqueia Esc na escrita e restaura foco (ressalva D-15).

## 4. Não verificável só pelo código

- **CLS/scroll/foco reais** (D-09, D-19, D-27, D-29, D-36): magnitude exige rodar com rede/CPU limitadas e medir; idem duração dos flashes D-04/D-07/D-28.
- **Conteúdo de `error.message`** (D-16, D-26): se a API já devolve pt-BR amigável, a severidade cai; se devolve erro técnico/inglês, sobe. Camada de API não auditada.
- **Resposta do assistente em texto puro** (`ACP:88,530-532`): se o modelo devolve markdown, `**`/`|` aparecem crus — verificar com resposta real antes de virar achado #9.
- **Proporções reais**: validados × referência (peso do D-10), volume de modelos/prompts (4 filtros são excesso ou necessidade?), uso dos filtros categoria×finalidade e hábito do "Conferir resultado" — telemetria/observação, não código.
- **Metadados das calculadoras** (descrições, helpers, tones por instrumento) vivem fora de `medcalc-ui`: auditado o invólucro, não cada texto individual contra #2.
- **Casca/tema**: skeleton do layout raiz pode cobrir parte do D-03; contraste dos tons em claro/escuro, alvos de toque reais, teclado/leitor de tela nos diálogos aninhados e `aria-live` concorrentes, viewport estreita e teclado virtual no modal — dependem de renderização.
- **Restaurar pendência fora de `/pending`**: se há lixeira genérica em outra rota, o custo do D-22 cai, mas o misclick segue sem rede no ponto da ação.
- **Intenção de referência (#9)**: sem registro no código de quais apps reais inspiraram hub/master-detail; julgado só pela convenção resultante.

## 5. Ordem de correção sugerida (pela ordem do guia)

1. **Remoção pura (#5+#2+#6):** D-05, D-06, D-10, D-11, D-12, D-21, D-31, D-32, D-35, D-38 — maior ganho visual, menor risco; D-05+D-21 juntos invertem o selo para a exceção real.
2. **Cor e copy (#1+#4):** D-15, D-25 (contexto do paciente — subir na fila pelo risco clínico), D-41, D-42, D-47, D-49, D-50, D-51.
3. **Interação (#3+#8):** D-01, D-02, D-13, D-22, D-23, D-34, D-37, D-45, D-46, D-52.
4. **Carregamento (#7+#10):** D-03, D-04, D-07, D-08, D-09, D-18, D-19, D-20, D-27, D-28, D-29, D-30, D-36 — um skeleton por formato resolve a família inteira; D-04 e D-07 são flash de estado errado, tratar como alta.
5. **#9 contínuo:** D-17 (seção na URL), D-53 (segmented), D-14/D-16/D-26 (vazio com saída, erro com retry) como padrão de componente, não correção tela a tela.
