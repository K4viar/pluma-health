# Guia de UI "detalhes" — 25 microinterações para agentes de desenvolvimento

Guia de trabalho para qualquer agente (ou humano) que crie, altere ou revise
interfaces do Pluma Health. Baseado no vídeo **"Watch 25 details that make your
UX/UI look and feel a little less generic"**, de Luckforest (@the_luckforest),
publicado em 24/12/2026, duração 3:29:
<https://x.com/the_luckforest/status/2136038606888481261>

Cada segmento do vídeo mostra o mesmo detalhe em dois estados — **Without**
(sem o detalhe) e **With** (com o detalhe) — numa tela fictícia. Este guia
transforma cada ponto em regra operável: o que fazer, como reconhecer a
ausência, parâmetros concretos de implementação, exceções, aplicação no Pluma
e como verificar.

**Proveniência das imagens.** As imagens comparativas vivem em
`imagens-detalhes/` (25 comparativas + `frames-video/`). As imagens comparativas
de cada seção são _recriações fiéis_ dos exemplos do vídeo (mesmas telas
fictícias, mesmos textos, estados Without e With lado a lado), geradas por
`gerar-imagens.py`. Só foi possível capturar **2 frames reais** do player — o
ponto 1 no estado Without (~0:03) e o ponto 25 no estado With (~3:27) — que
estão em `imagens-detalhes/frames-video/` e citados no apêndice. O áudio do
vídeo não pôde ser verificado (sem legendas disponíveis); o conteúdo é
comunicado por texto e imagem na tela, e é isso que este guia registra. Os
timestamps são aproximados (±1s).

**O que é do vídeo e o que é nosso.** Os 25 títulos, os exemplos e a direção de
cada detalhe são do vídeo. As seções "como reconhecer", "exceções", "no Pluma
Health", os parâmetros de implementação, as etiquetas de prioridade e o
checklist são extrapolação nossa para o contexto de um prontuário clínico —
trate como regra do projeto, não como citação do autor.

## A tensão com o guia "unslop" — leia antes de aplicar qualquer ponto

Este guia é o **inverso** do guia anterior
([`guia-ui-unslop.md`](guia-ui-unslop.md), "How to unslop your
UI, part 1", @gkurttech). Lá, a regra era **remover**: texto, selo, cor e
estatística que fingem ser sistema. Aqui, o vídeo propõe **adicionar**:
animação, feedback, polimento. Os dois estão certos, em ordem:

1. **Primeiro unslop.** Tela inchada com microinteração em cima continua
   inchada — só que agora se mexe. Remova excesso antes de polir o que sobrou.
2. **Depois, polimento onde ele paga o custo.** Um detalhe deste guia só entra
   se resolver um problema nomeável: clique duplicado, submenu que fecha,
   número que treme, ação destrutiva fácil demais. "Fica bonito" não é
   justificativa suficiente num prontuário.
3. **Animação nunca atrasa tarefa clínica nem esconde estado.** Se o médico
   precisa esperar a animação para ler, clicar ou saber se salvou, a animação
   está errada — por mais suave que seja. Feedback acompanha a ação; não a
   antecede nem a bloqueia.

Para deixar isso operável, cada ponto recebe uma etiqueta de prioridade para o
Pluma Health:

- **ADOTAR** — resolve problema real de uso; deve ser o padrão onde o padrão
  se aplica. (11 pontos: #1, #2, #3, #4, #5, #10, #16, #20, #21, #23, #25)
- **CONSIDERAR** — útil em contexto específico; entra com justificativa no PR,
  não por padrão. (11 pontos: #6, #7, #8, #9, #12, #14, #15, #17, #18, #22,
  #24)
- **EVITAR NO CLÍNICO** — deleite decorativo que atrasa leitura ou esconde
  conteúdo; não usar em tela de trabalho do prontuário. (3 pontos: #11, #13,
  #19)

## Como usar este guia

1. **Antes de animar qualquer coisa:** confira a etiqueta do ponto e a regra
   de acessibilidade abaixo. Se o ponto é CONSIDERAR, escreva no PR qual
   problema ele resolve naquela tela.
2. **Parâmetros são teto, não meta.** As durações citadas (120–300ms na
   maioria) são o máximo aceitável; mais rápido quase sempre é melhor. Animação
   que o usuário percebe como "espera" já falhou.
3. **Em revisão/auditoria:** cite o ponto pelo número ("falta #4: valor
   atualizando sem tabular-nums") e mostre o antes/depois.
4. **Conflito com regra clínica/de segurança:** segurança clínica vence sempre.
   Nenhum detalhe deste guia pode suavizar, atrasar ou esconder alerta de
   alergia, interação ou valor crítico.
5. **Onde este guia mora:** `docs/design/guia-ui-detalhes.md` (com a pasta
   `imagens-detalhes/` ao lado), junto do guia unslop, referenciado na tabela
   "Docs by area" do `AGENTS.md`.

## Acessibilidade — regra que vale para os 25 pontos

- **`prefers-reduced-motion` é obrigatório.** Toda animação deste guia tem
  versão reduzida: sem deslocamento, sem escala, sem tremida — no máximo um
  crossfade curto de opacidade, ou troca instantânea. Implementação padrão:

  ```css
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      transition-duration: 0.01ms !important;
    }
  }
  ```

  (Ajustar por componente quando a troca instantânea quebrar o entendimento —
  ex.: manter o estado final e um fade de 100ms.)

- **Movimento nunca é o único canal.** Tudo que a animação comunica (erro,
  sucesso, direção, destino) precisa existir também em texto, cor ou estado
  persistente. Quem não vê a animação não pode perder a informação.
- **Nada pisca, pulsa em loop ou se move sozinho** em tela clínica. Pulso é
  uma vez, em resposta a ação do usuário (#6); cascata é na entrada, uma vez
  (#22).
- **Alvo e foco não mudam durante a animação.** Elemento animando continua
  clicável/focável no lugar final, ou a animação é curta demais para importar
  (<200ms). Layout shift continua proibido (unslop #7).

## Princípio por trás dos 25 pontos

Interface genérica é a que trata toda ação como troca seca de estado: clicou,
piscou, mudou. Os detalhes que tiram o genérico são os que **mostram a relação
entre causa e efeito**: de onde o menu nasceu (#5), para onde o item foi
(#20), quanto o número mudou e em que direção (#12), que o clique registrou
(#6, #23), que a ação é pesada demais para um clique só (#2). Polimento bom é
informação sobre o que acabou de acontecer — não enfeite sobre o que vai
acontecer.

No Pluma isso tem um filtro a mais: quem usa é médico em atendimento, com
paciente na frente. Detalhe que informa em 200ms é bem-vindo; detalhe que
entretém por 600ms é imposto. As etiquetas acima são esse filtro, ponto a
ponto.

---

## #1 — Safe triangle (triângulo seguro) · **ADOTAR**

![Comparativo do ponto 1](imagens-detalhes/01-safe-triangle.png)

_Vídeo: ~0:02. Menu Open/Share/Rename/Duplicate/Move to…/Delete com submenu
Email/Messages/Notes/Copy link/More…; headline Without: "Why does this
submenu keep closing?". Frame real do estado Without:
`imagens-detalhes/frames-video/01-ruim-safe-triangle.png`._

**Regra.** Submenu aberto por hover não pode fechar quando o mouse se move na
diagonal em direção a ele — mesmo cruzando outros itens do menu pai. O caminho
natural até o submenu é diagonal; exigir movimento em "L" (direita, depois
baixo) é punir o gesto normal.

**Como reconhecer a violação**

- `onMouseEnter` em cada item trocando o submenu instantaneamente, sem
  tolerância.
- Teste manual: abrir o submenu e mover o mouse em diagonal reta até o item
  mais distante dele. Se fechar no caminho, é violação.

**Como fazer**

- Triângulo seguro: ao sair do item pai, trace o triângulo entre a posição do
  cursor e os dois cantos do submenu voltados para o menu. Enquanto o cursor
  estiver dentro dele (e se movendo), adie a troca de item; reavalie a cada
  `mousemove`. Bibliotecas de menu (Radix, Ariakit, Floating UI) já
  implementam — prefira a da biblioteca a código próprio.
- Tolerância máxima ~300–500ms de permanência dentro do triângulo sem chegar
  ao submenu; depois disso, a troca acontece (senão o menu parece travado).
- Teclado não é afetado: setas navegam, `→` entra no submenu, `Esc` fecha um
  nível por vez.

**Exceções legítimas**

- Menu aberto por clique (não hover): o submenu abre por clique/toque e só
  fecha por clique fora — o problema não existe. Em tela de toque, hover não
  existe; não simule.

**No Pluma Health**

- Qualquer menu com submenu (ações do paciente, modelos de documento,
  exportar/compartilhar): usar o comportamento da biblioteca de menus, não
  hover caseiro. Se o menu atual é por clique, manter — é mais previsível em
  uso clínico que hover.

**Verificação.** Diagonal rápida e diagonal lenta até o último item do submenu
sem fechar; parar o mouse sobre outro item por >500ms troca o submenu;
teclado completo sem mouse.

---

## #2 — Hold to delete (segurar para apagar) · **ADOTAR**

![Comparativo do ponto 2](imagens-detalhes/02-hold-to-delete.png)

_Vídeo: ~0:12. Card "Summer campaign", 128 files, botão "Delete project";
segurar ~1,1s preenchendo o botão executa, soltar antes cancela._

**Regra.** Ação destrutiva e irreversível exige intenção sustentada, não um
clique. Segurar-para-confirmar substitui o modal de confirmação que todo mundo
clica no automático: a fricção é proporcional à irreversibilidade e o
progresso é visível.

**Como reconhecer a violação**

- Botão vermelho de um clique para apagar algo sem desfazer.
- Modal "Tem certeza?" como única proteção de ação frequente — vira reflexo
  em uma semana de uso e não protege mais nada.

**Como fazer**

- Pressionar inicia preenchimento (largura/fundo) em ~900–1200ms; completar
  executa; soltar, sair do botão ou apertar `Esc` cancela e o preenchimento
  recua rápido (~150ms).
- Rótulo diz o gesto: "Segure para apagar" (não só "Apagar" com gesto
  escondido). Durante o preenchimento, manter o rótulo legível.
- Teclado: focar e segurar `Enter`/`Espaço` pelo mesmo tempo, com o mesmo
  preenchimento; leitor de tela anuncia a instrução (`aria-describedby`).
- Se a ação tem desfazer confiável, prefira executar + toast com "Desfazer"
  (unslop #3) — hold é para o que **não** tem volta.

**Exceções legítimas**

- Ação destrutiva rara e catastrófica (apagar o cofre inteiro): hold não
  basta; exige digitar confirmação ou senha. Hold é para o destrutivo de
  rotina.
- Emergência clínica: nada que precise ser rápido pode exigir segurar.

**No Pluma Health**

- Apagar documento/modelo/anexo sem lixeira: hold-to-delete ou desfazer —
  nunca clique único, nunca só modal reflexo.
- Nunca em ação clínica urgente (cancelar alerta, encerrar atendimento).

**Verificação.** Clique rápido não apaga; segurar até o fim apaga; soltar no
meio cancela sem resíduo; funciona só com teclado.

---

## #3 — Concentric corners (cantos concêntricos) · **ADOTAR**

![Comparativo do ponto 3](imagens-detalhes/03-concentric-corners.png)

_Vídeo: ~0:25. Card dentro de card com folga de 40px: raios 57/40 deixam a
distância desigual no canto; 88 = 48 + 40 mantém a folga constante._

**Regra.** Quando um elemento arredondado está dentro de outro com folga `g`,
o raio externo é o raio interno **mais a folga**: `r_externo = r_interno + g`.
Raios iguais em camadas aninhadas fazem o canto interno "apertar" o externo —
o olho percebe mesmo sem saber nomear.

**Como reconhecer a violação**

- `border-radius` idêntico (ex.: 12px) em card, card interno, botão e imagem
  aninhados, com paddings diferentes.
- Zoom no canto: a distância entre as duas curvas varia ao longo da curva.

**Como fazer**

- Defina tokens de raio derivados: se o card usa `padding: 16px` e o conteúdo
  interno tem raio 8px, o card tem raio 24px. Em CSS, `calc()` resolve:
  `--r-outer: calc(var(--r-inner) + var(--gap))`.
- Vale para botão dentro de toolbar segmentada, imagem dentro de moldura,
  avatar dentro de chip, pílula de aba dentro do trilho (#21).

**Exceções legítimas**

- Folga grande em relação ao raio (card de página com conteúdo pequeno no
  meio): a relação deixa de ser percebida; raio padrão basta.
- Elemento interno reto (tabela, gráfico) dentro de card arredondado: o card
  arredonda, o conteúdo não precisa acompanhar.

**No Pluma Health**

- Cards do prontuário, painéis de exame e modais: aplicar a fórmula nos
  tokens de `packages/ui` uma vez, em vez de corrigir tela a tela.

**Verificação.** Inspeção visual dos cantos aninhados em zoom 200%: distância
constante entre curvas. No código: nenhum raio aninhado "no olho" fora dos
tokens.

---

## #4 — Tabular numbers (números tabulares) · **ADOTAR**

![Comparativo do ponto 4](imagens-detalhes/04-tabular-numbers.png)

_Vídeo: ~0:35. Card "Sales today" $41,395.26 atualizando: sem tabular, o
número treme; com `tabular-nums`, só o dígito muda._

**Regra.** Número que atualiza, alinha em coluna ou é comparado entre linhas
usa dígitos de largura fixa. Fonte proporcional faz "1" estreito e "8" largo:
o valor inteiro dança a cada atualização e colunas nunca alinham.

**Como reconhecer a violação**

- Contador, relógio, valor monetário ou resultado de exame mudando de largura
  ao mudar de dígito.
- Coluna de valores com a vírgula desalinhada entre linhas.

**Como fazer**

- Uma linha de CSS no componente de número:
  `font-variant-numeric: tabular-nums;` (a fonte precisa ter o recurso
  OpenType `tnum` — a maioria das fontes de UI tem; se não tiver, troque a
  fonte dos números, não aceite o tremor).
- Aplique também a horários, doses, medidas e qualquer tabela numérica —
  mesmo estática, pelo alinhamento.

**Exceções legítimas**

- Número em texto corrido/prosa (idade numa frase): proporcional é o desenho
  normal da fonte e não treme porque não atualiza.

**No Pluma Health**

- Resultados de exame, sinais vitais, doses, horários da agenda, contadores:
  tabular sempre. Em exame, alinhamento de coluna é leitura clínica, não
  estética.

**Verificação.** Atualizar o valor repetidamente (ou trocar 1↔8 nos dígitos):
nenhum deslocamento horizontal. Coluna de valores com vírgulas alinhadas.

---

## #5 — Origin-aware menus (menus que nascem do botão) · **ADOTAR**

![Comparativo do ponto 5](imagens-detalhes/05-origin-aware-menus.png)

_Vídeo: ~0:45. Botão "+ New" sobre lista Files: o menu surge do nada no
Without; no With, nasce do botão._

**Regra.** Menu, popover e tooltip animam a partir do elemento que os abriu:
`transform-origin` no gatilho, escala curta de ~0.95→1 com fade. O olho
conecta causa e efeito e sabe para onde o menu "volta" ao fechar.

**Como reconhecer a violação**

- Popover que aparece com fade genérico do centro da tela ou de origem
  arbitrária, sem relação com o clique.
- Menu que abre longe do gatilho sem âncora visual.

**Como fazer**

- `transform-origin` calculado pela posição do gatilho (canto mais próximo);
  animação de 120–160ms, `ease-out`; fechar em ~100ms, caminho inverso.
- Bibliotecas de posicionamento (Floating UI/Radix) expõem a origem; use-a em
  vez de animação fixa.
- O menu já nasce clicável no lugar final — a animação é só visual, nunca
  bloqueia o clique de quem já sabe onde vai clicar.

**Exceções legítimas**

- Modal central (#10): a origem é o centro da tela por definição; escala
  0.98→1 + fade basta, sem fingir que nasceu do botão.
- `prefers-reduced-motion`: fade de 100ms ou troca instantânea.

**No Pluma Health**

- Menus de ação (paciente, documento, atendimento) e seletores: origem no
  botão, sempre. É o detalhe mais barato da lista — uma propriedade CSS.

**Verificação.** Abrir/fechar menus em cantos diferentes da tela: a animação
sempre parte do gatilho; clicar rápido num item durante a abertura funciona.

---

## #6 — Pulse to confirm (pulso de confirmação) · **CONSIDERAR**

![Comparativo do ponto 6](imagens-detalhes/06-pulse-to-confirm.png)

_Vídeo: ~0:55. Caneca $24, "Add to cart": o selo do carrinho pulsa ao ir de
2 para 4._

**Regra.** Quando o efeito de uma ação acontece longe do clique (contador,
selo, outra área da tela), o destino reage uma vez para confirmar. Sem isso, o
usuário clica de novo "para garantir" — e duplica o efeito.

**Como reconhecer a violação**

- Ação com efeito fora da vista imediata e nenhum feedback no destino nem no
  botão.
- Usuário clicando duas vezes na mesma ação em teste de uso.

**Como fazer**

- Pulso único de escala 1→1.25→1 em ~300ms no selo/contador, junto com a
  troca do número (#4 tabular para não tremer).
- Feedback também no botão quando o destino está fora da tela (estado
  "Adicionado ✓" temporário, #8).
- Nunca pulso em loop, nunca pulso sem ação do usuário.

**Exceções legítimas**

- Efeito visível no próprio lugar do clique (item entra na lista à vista):
  a mudança já é o feedback; pulso vira ruído.
- Alerta clínico não "pulsa para confirmar" — alerta é estado persistente
  (unslop #6), não animação.

**No Pluma Health**

- Adicionar exame/medicamento a uma lista fora da vista, contador de
  pendências ao concluir item: pulso único no contador. Só onde houver clique
  duplicado observado ou provável.

**Verificação.** Um clique = um pulso = um incremento; segurar/repetir não
empilha pulsos; com reduced-motion, só o número muda.

---

## #7 — Expand the element (expandir o elemento) · **CONSIDERAR**

![Comparativo do ponto 7](imagens-detalhes/07-expand-the-element.png)

_Vídeo: ~1:05. Grade Lisbon/Kyoto/Oslo/Lima: clicar abre página nova no
Without; no With, o card expande no lugar._

**Regra.** Ao abrir o detalhe de um item de grade/lista, o próprio item pode
expandir até virar a tela de detalhe (shared-element transition), preservando
o contexto de onde se veio. Voltar é encolher de volta ao lugar exato.

**Como reconhecer a violação**

- Lista→detalhe com troca seca de página e perda da posição de rolagem ao
  voltar (o problema real por trás do efeito).
- Usuário "se perdendo" entre lista e detalhe em fluxos de vai-e-volta.

**Como fazer**

- View Transitions API (`document.startViewTransition`) com
  `view-transition-name` no card e no cabeçalho do detalhe; duração
  250–350ms. Sem suporte, degrada para navegação normal — nunca quebrar.
- O pré-requisito barato vem antes do efeito: restaurar rolagem e foco ao
  voltar da lista. Isso resolve 80% do problema sem animação nenhuma.
- Não expandir se o detalhe é fluxo de trabalho longo (formulário, editor):
  aí é página própria com URL (unslop #3), e a transição só atrasa.

**Exceções legítimas**

- Detalhe que é outra tarefa (assinar, prescrever): navegação clara, sem
  fingir continuidade.
- `prefers-reduced-motion`: sem transição de elemento.

**No Pluma Health**

- Considerar só em navegação de consulta rápida (exame → detalhe do exame,
  documento → leitura). Prontuário e atendimento são páginas de trabalho:
  navegação direta, com rolagem/foco restaurados ao voltar.

**Verificação.** Ida e volta mantêm posição e foco; botão voltar do navegador
funciona; sem suporte à API, nada quebra.

---

## #8 — Blurred icon swap (troca de ícone com blur) · **CONSIDERAR**

![Comparativo do ponto 8](imagens-detalhes/08-blurred-icon-swap.png)

_Vídeo: ~1:13. Botão "Copy link" vira "Copied" com check; no With, blur
durante a troca._

**Regra.** Ícone/texto que troca de estado no mesmo botão (copiar→copiado,
salvar→salvo) faz crossfade com blur leve no meio do caminho, em vez de corte
seco de um frame para o outro. O blur mascara a troca e o olho lê "mudou de
estado", não "piscou".

**Como reconhecer a violação**

- Ícone que troca instantaneamente e parece glitch, principalmente com
  larguras diferentes entre os dois estados (botão muda de tamanho).
- Confirmação de ação que o usuário não percebe e repete.

**Como fazer**

- Troca em ~150–200ms: opacidade 1→0 com `filter: blur(4px)` e escala 0.9 no
  meio, entra o novo estado desfazendo o blur. Largura do botão fixa ou
  animada para não empurrar vizinhos (unslop #7).
- Estado temporário reverte sozinho após ~2s (copiado→copiar), com a mesma
  transição.
- O estado também existe em texto/`aria-live` — blur não é o único canal.

**Exceções legítimas**

- Troca de estado persistente e importante (ligado/desligado): o estado final
  precisa ser inequívoco sem depender da animação; blur opcional.
- Reduced-motion: crossfade simples ou troca seca.

**No Pluma Health**

- Copiar resumo/link, salvar rascunho, favoritar modelo: troca com blur onde
  o botão confirma a própria ação. Não usar para esconder erro — erro é
  mensagem, não ícone (#24).

**Verificação.** Clicar e observar: sem salto de layout, estado final legível,
reversão automática, anúncio para leitor de tela.

---

## #9 — Rubber band scroll (rolagem elástica) · **CONSIDERAR**

![Comparativo do ponto 9](imagens-detalhes/09-rubber-band-scroll.png)

_Vídeo: ~1:21. Lista Files: para dura no fim no Without; estica e rebate no
With._

**Regra.** Ao atingir o fim de uma área rolável, o conteúdo responde ao gesto
(estica além do limite e volta com mola), dizendo "acabou" pelo tato visual.
Fim que para duro é ambíguo: acabou ou travou?

**Como reconhecer a violação**

- Lista/painel interno que para seco no fim, sem nenhum sinal — pior quando a
  rolagem da página também está travada atrás.
- Rolagem aninhada que "rouba" o gesto e não devolve para a página.

**Como fazer**

- Na web, o overscroll elástico já é comportamento da plataforma
  (iOS/macOS/trackpad): a regra prática é **não brigar com ele** — nada de
  `overscroll-behavior: none` global nem rolagem customizada em JS para
  imitar física.
- Onde a plataforma não dá o efeito (Windows, Android web), aceite o fim seco
  com um sinal estático quando importar: rodapé "fim da lista", contador
  "128 de 128".
- `overscroll-behavior: contain` só em modal/painel para não rolar o fundo —
  contenção, não eliminação do feedback.

**Exceções legítimas**

- Canvas/editor com gesto próprio (mapa, desenho): a física é do editor.
- Reduced-motion/sensibilidade vestibular: sem elástico customizado.

**No Pluma Health**

- Listas longas (pacientes, exames, documentos): manter o comportamento
  nativo da plataforma; contador de itens quando o fim importa. Não
  implementar física de rolagem própria.

**Verificação.** Rolar até o fim em cada plataforma: há sinal de fim (elástico
nativo ou rodapé) e a página atrás não rola junto em modal.

---

## #10 — Stage the focus (preparar o foco) · **ADOTAR**

![Comparativo do ponto 10](imagens-detalhes/10-stage-the-focus.png)

_Vídeo: ~1:29. Diálogo "Share this file?": fundo nítido competindo no
Without; fundo escurece e encolhe no With._

**Regra.** Diálogo modal tem palco: o fundo escurece (scrim) e recua levemente
(escala ~0.97), deixando um único plano de decisão. Modal sobre fundo nítido
parece um card a mais e o usuário não sabe o que está inerte.

**Como reconhecer a violação**

- Modal sem scrim, ou scrim tão claro que o fundo continua legível/clicável
  na aparência.
- Dois planos com o mesmo peso visual disputando leitura.

**Como fazer**

- Scrim `rgba(0,0,0,.4–.55)` com fade de ~150ms; conteúdo de fundo com
  escala 0.97–0.98 e, se a plataforma permitir barato, blur leve (2–4px) —
  blur em tela grande custa GPU; meça antes.
- Fundo inerte de verdade, não só visual: `inert`/focus-trap, `Esc` fecha um
  nível (unslop #3), foco volta ao gatilho ao fechar.
- Diálogo entra com escala 0.98→1 + fade em ~180ms; sai em ~120ms.

**Exceções legítimas**

- Painel não-modal (inspetor lateral que convive com a tela): sem scrim,
  porque o fundo continua utilizável — e isso precisa estar claro no desenho.
- Alerta crítico de segurança: palco mais forte, não mais fraco.

**No Pluma Health**

- Todo modal (confirmação, assinatura, compartilhamento): scrim + recuo do
  fundo + foco preso. É também o que torna "modal dentro de modal" visível
  quando acontece — e portanto mais fácil de flagrar em auditoria.

**Verificação.** Com o modal aberto: fundo ilegível e inclicável, Tab não sai
do diálogo, `Esc` fecha um nível, foco retorna ao botão que abriu.

---

## #11 — Dark mode wipe (transição de tema em círculo) · **EVITAR NO CLÍNICO**

![Comparativo do ponto 11](imagens-detalhes/11-dark-mode-wipe.png)

_Vídeo: ~1:35. Tela "Good evening" (Focus/Meetings/Messages): tema troca em
flash no Without; círculo escuro expande do botão no With._

**Regra do vídeo.** Trocar de tema com um círculo que expande a partir do
botão e "pinta" o tema novo por cima do antigo, em vez de flash instantâneo.

**Por que evitar no Pluma**

- É deleite puro: não informa nada, não confirma nada, não orienta ninguém.
  Custa View Transitions + `clip-path` animado sobre a tela inteira (GPU,
  casos de borda com elementos fixos/canvas) para um gesto que o médico faz
  uma vez e esquece.
- Durante o wipe, metade da tela está num tema e metade no outro: qualquer
  leitura nesse meio segundo é leitura de tela inconsistente.
- O flash que ele "corrige" não é problema real: troca de tema é ação rara,
  deliberada e com resultado óbvio.

**Como reconhecer a tentação**

- PR que adiciona transição de tema elaborada enquanto a tela ainda tem texto
  extra e selo em toda linha (unslop não aplicado). Ordem errada.

**O que fazer em vez disso**

- Troca instantânea, ou fade global de 100–150ms se o flash incomodar.
  Investir o esforço em tema escuro bem feito (contraste, cores semânticas
  consistentes) — isso sim é usado todo dia.

**Exceções legítimas**

- Site de marketing/landing do Pluma: espetáculo ali é função do site, não do
  prontuário. Fora da área de trabalho, o wipe é aceitável.

**Verificação.** Trocar o tema no app: instantâneo ou fade curto, nenhum
estado intermediário legível, nenhuma animação sobre a tela clínica.

---

## #12 — Rolling numbers (números que rolam) · **CONSIDERAR**

![Comparativo do ponto 12](imagens-detalhes/12-rolling-numbers.png)

_Vídeo: ~1:43. "Visitors today" 1,284→1,392: salto seco no Without; dígitos
rolam mostrando direção no With._

**Regra.** Número que muda com significado de tendência rola como odômetro
(dígitos sobem/descem) e mostra o delta, para direção e magnitude serem lidas
sem comparar de memória.

**Como reconhecer a violação**

- Indicador que salta de valor e o usuário pergunta "subiu ou desceu? quanto?"
- Animação de contagem longa (1–2s) em número que já era conhecido — teatro.

**Como fazer**

- Rolagem por dígito em 300–500ms, `ease-out`, só nos dígitos que mudaram;
  delta explícito ao lado ("↑108") como texto persistente, não só animação.
- Combinar com #4 (tabular) para a largura não oscilar durante a rolagem.
- Atualização frequente (a cada segundo): sem rolagem — valor estável e
  delta bastam; rolar sem parar é ruído.

**Exceções legítimas**

- **Valor clínico nunca rola.** Resultado de exame, dose, sinal vital: o
  número certo, legível no primeiro frame. Tendência clínica se mostra com
  gráfico/série histórica, não com odômetro.
- Reduced-motion: troca seca + delta.

**No Pluma Health**

- Considerar só em indicadores administrativos (atendimentos hoje, pendências
  resolvidas) onde tendência importa. Nada de rolar valor de paciente.

**Verificação.** Mudança de valor: direção óbvia sem memória, delta legível
depois que a animação acaba, nenhum valor clínico animado.

---

## #13 — Text decode (texto que decodifica) · **EVITAR NO CLÍNICO**

![Comparativo do ponto 13](imagens-detalhes/13-text-decode.png)

_Vídeo: ~1:51. Card escuro, "Access granted" em verde-menta mono: aparece
pronto no Without; decodifica de caracteres embaralhados no With._

**Regra do vídeo.** Texto surge como caracteres aleatórios que resolvem letra
a letra até a frase final — estética de terminal/hacker.

**Por que evitar no Pluma**

- Atrasa a leitura de propósito: durante ~600ms o texto é ilegível por
  desenho. Em prontuário, texto ilegível — mesmo que por estilo — é defeito.
- Comunica "tecnologia" como metáfora, o oposto do copy simples (unslop #4).
  Num produto clínico, confiança vem de clareza, não de efeito.
- Leitor de tela e busca na página enxergam caracteres embaralhados se a
  implementação for descuidada.

**Como reconhecer a tentação**

- Efeito aplicado a título, estado vazio ou confirmação ("acesso liberado",
  "documento assinado") para "dar personalidade".

**O que fazer em vez disso**

- Texto legível no primeiro frame. Se quiser marcar uma transição de estado,
  fade curto (#8) ou nada.

**Exceções legítimas**

- Nenhuma em tela de trabalho. Em material de marketing, é escolha de marca —
  fora deste guia.

**Verificação.** Nenhum texto do app passa por estado embaralhado; busca na
página e leitor de tela leem o texto final desde o início.

---

## #14 — Drag lift (levantar ao arrastar) · **CONSIDERAR**

![Comparativo do ponto 14](imagens-detalhes/14-drag-lift.png)

_Vídeo: ~1:58. Lista Files com alças: arrastar plano no Without; linha levanta
com sombra e abre espaço no With._

**Regra.** Item sendo arrastado sai do plano: sombra maior, escala leve
(~1.02), e os vizinhos abrem espaço mostrando onde ele vai cair. Sem isso,
reordenar é adivinhação.

**Como reconhecer a violação**

- Arrastar sem elevação nem indicador de destino; item "some" ou fica
  translúcido demais para ler.
- Reordenação só por arrastar, sem alternativa de teclado.

**Como fazer**

- Ao pegar: sombra de elevação + escala 1.02 em ~120ms; durante: espaço
  aberto (gap) na posição de destino, vizinhos deslizando em ~150ms; ao
  soltar: assenta em ~150ms e confirma (persistência otimista, #23, com
  rollback se falhar).
- Alça visível ou linha inteira arrastável com cursor `grab/grabbing`;
  arrastar não pode conflitar com selecionar texto/clicar (limiar de ~4px
  antes de iniciar).
- Teclado obrigatório: focar item + atalho (ex.: `Ctrl+↑/↓` ou
  `Espaço` para pegar/soltar) com anúncio da nova posição.

**Exceções legítimas**

- Lista cuja ordem é dado clínico (ordem de medicamentos numa prescrição
  assinada): reordenar livremente pode ser proibido pelo domínio — aí nem
  arrastar existe.

**No Pluma Health**

- Considerar onde reordenar é tarefa real: modelos, itens de template, ordem
  de exames favoritos. Com alternativa de teclado desde o primeiro PR.

**Verificação.** Arrastar mostra destino antes de soltar; `Esc` cancela e
restaura; teclado reordena e anuncia; falha ao salvar reverte com aviso.

---

## #15 — Avatar fan-out (avatares que se espalham) · **CONSIDERAR**

![Comparativo do ponto 15](imagens-detalhes/15-avatar-fan-out.png)

_Vídeo: ~2:06. "Website redesign" com avatares sobrepostos Mia/Leo/Ana/Ben/Zoe:
anônimos no Without; espalham e mostram nomes no With._

**Regra.** Pilha de avatares sobrepostos economiza espaço, mas esconde quem
está ali. No hover/foco, a pilha abre (fan-out) e cada avatar ganha nome —
compacto em repouso, identificado sob demanda.

**Como reconhecer a violação**

- Pilha de avatares sem nome acessível em nenhum gesto: decoração de
  "colaboração".
- Identidade importante só disponível em tooltip de hover (inacessível em
  toque/teclado).

**Como fazer**

- Hover/foco no grupo: avatares deslizam para fora da sobreposição em
  ~200ms e nomes aparecem (ou lista ao lado). Toque: primeiro toque abre,
  segundo age.
- Cada avatar com `aria-label`/texto do nome sempre, animação ou não.
- Limite visual: além de ~5, "+N" com lista completa ao abrir.

**Exceções legítimas**

- **Identidade clínica não depende de hover.** Quem atendeu, quem assinou,
  quem alterou: nome legível sem gesto nenhum. Fan-out é para presença/
  colaboração, não para autoria de registro.

**No Pluma Health**

- Considerar em presença colaborativa (quem está vendo/editando), se existir.
  Autoria e responsabilidade em documento: nome sempre visível.

**Verificação.** Nomes alcançáveis por hover, toque e teclado; leitor de tela
anuncia quem está no grupo sem precisar da animação.

---

## #16 — Toast stack (pilha de toasts) · **ADOTAR**

![Comparativo do ponto 16](imagens-detalhes/16-toast-stack.png)

_Vídeo: ~2:13. Toasts "File shared", "Mia joined", "Backup finished":
competindo no Without; pilha compacta que expande no hover no With._

**Regra.** Notificações temporárias se agrupam numa pilha compacta com
profundidade visível (dá para ver que há mais atrás) e expandem no
hover/foco para leitura e ação. Toast que empilha sem limite vira parede de
avisos cobrindo a tela — e some antes de ser lido.

**Como reconhecer a violação**

- Três ou mais toasts simultâneos ocupando altura de tela, cada um com seu
  timer correndo.
- Toast com ação ("Desfazer") que expira enquanto o usuário lê outro toast.

**Como fazer**

- Pilha com no máximo o toast da frente legível e as bordas dos próximos
  visíveis (deslocamento ~8–12px, escala ~0.95); hover/foco expande a lista
  completa e **pausa todos os timers**.
- Timer generoso (≥5s; ≥10s se há ação), fechar manual sempre disponível,
  `aria-live="polite"` sem roubar foco.
- Erro importante não é toast: é mensagem persistente no lugar do problema.
  Toast é para confirmação e desfazer.

**Exceções legítimas**

- Alerta clínico crítico: nunca toast temporário. Estado persistente até ser
  tratado (unslop #6).

**No Pluma Health**

- Confirmações (salvo, compartilhado, backup concluído) e desfazer de
  exclusão (#20): pilha única, timers pausáveis. Auditar telas que disparam
  vários toasts em sequência (importação, sincronização).

**Verificação.** Disparar 4 avisos: um legível, pilha visível, hover expande e
pausa timers, "Desfazer" alcançável por teclado antes de expirar.

---

## #17 — Swipe actions (ações no swipe) · **CONSIDERAR**

![Comparativo do ponto 17](imagens-detalhes/17-swipe-actions.png)

_Vídeo: ~2:21. Mensagens Mia/Leo/Ana/Ben/Zoe com Archive/Delete em toda linha
no Without; atrás do swipe no With._

**Regra.** Em lista de toque, ações ocasionais por linha (arquivar, apagar)
podem morar atrás do gesto de deslizar, limpando a lista em repouso. Botão em
toda linha cobra atenção de quem só quer ler.

**Como reconhecer a violação**

- Dois botões por linha em lista longa, competindo com o conteúdo (é também
  unslop #5/#6: ação ocasional com peso permanente).
- Swipe como **único** caminho para a ação: gesto invisível, sem descoberta,
  inacessível para quem não pode deslizar.

**Como fazer**

- Deslizar revela ações com limiar e resistência; deslizar até o fim só
  executa ação reversível (arquivar) — destrutivo exige toque no botão
  revelado (#2).
- Caminho alternativo sempre: menu da linha (⋯), ação no detalhe, ou seleção
  múltipla. Swipe é atalho, nunca a única porta.
- Descoberta: primeira vez, a linha "espiar" o gesto (deslizar parcial e
  voltar) ou dica contextual única — sem tutorial permanente.
- Desktop: hover revela as mesmas ações; teclado: menu da linha focável.

**Exceções legítimas**

- Ação frequente e central da linha: botão visível é mais rápido que gesto.
- Ação destrutiva irreversível: nunca só swipe completo.

**No Pluma Health**

- Considerar no Android (lista de pacientes/documentos: arquivar, favoritar),
  sempre com menu alternativo. Na web/desktop, hover/menu resolve sem gesto.

**Verificação.** Ação alcançável por swipe, toque no menu e teclado; swipe
completo não apaga nada irreversível; lista em repouso sem botões repetidos.

---

## #18 — Checkmark draw (check desenhado) · **CONSIDERAR**

![Comparativo do ponto 18](imagens-detalhes/18-checkmark-draw.png)

_Vídeo: ~2:28. "Paid $24": confirmação seca no Without; check desenhado por
traço no With._

**Regra.** Conclusão importante (pagamento, assinatura, envio) pode ser
confirmada com o check se desenhando por traço — o olho acompanha o gesto de
"concluído" e registra que terminou, em vez de duvidar se já pode sair.

**Como reconhecer a violação**

- Sucesso instantâneo e seco em fluxo longo, gerando "foi? já posso fechar?"
  e clique repetido.
- Animação de sucesso longa (>1s) bloqueando o próximo passo — o erro oposto.

**Como fazer**

- SVG com `stroke-dasharray`/`stroke-dashoffset`: círculo e check em
  ~500–700ms no total, `ease-out`. O texto de confirmação ("Pago", "Assinado
  às 14:32") já está legível desde o início — a animação acompanha, não
  antecede a informação.
- Próximo passo disponível imediatamente; a animação nunca é pedágio.
- Reduced-motion: check aparece pronto.

**Exceções legítimas**

- Confirmação rotineira e frequente (salvar rascunho): check desenhado toda
  vez vira cerimônia; use a troca de ícone do #8 ou nada.
- Erro não ganha "X desenhado" teatral: erro é mensagem clara (#24).

**No Pluma Health**

- Considerar em marcos raros: documento assinado, backup restaurado,
  importação concluída. Com horário/identificador do que foi concluído ao
  lado — o check confirma, o texto prova.

**Verificação.** Confirmação legível no primeiro frame, animação ≤700ms sem
bloquear clique, versão reduced-motion instantânea.

---

## #19 — Carousel depth (profundidade no carrossel) · **EVITAR NO CLÍNICO**

![Comparativo do ponto 19](imagens-detalhes/19-carousel-depth.png)

_Vídeo: ~2:36. Cards Oslo/Lima: iguais no Without; central maior, vizinhos
menores e apagados no With._

**Regra do vídeo.** Carrossel com profundidade: card central maior e nítido,
vizinhos menores, apagados e levemente recuados, para o foco ficar óbvio.

**Por que evitar no Pluma**

- O problema não é a falta de profundidade; é o carrossel. Carrossel esconde
  conteúdo atrás de gesto, quebra busca na página, dificulta comparar itens e
  é hostil a teclado/leitor de tela. Profundidade só decora um padrão que já
  não deveria estar num prontuário.
- Item "apagado" de propósito é informação escondida de propósito — o oposto
  de badge só para exceção (unslop #6) e de estado sempre legível.
- Em lista clínica, o formato certo é lista/grade com tudo visível e rolagem
  normal (unslop #8: linha inteira clicável).

**Como reconhecer a tentação**

- "Galeria" de exames/documentos/modelos em carrossel porque "fica moderno".

**O que fazer em vez disso**

- Grade ou lista com rolagem, busca e filtro. Se há um item em foco, destaque
  por borda/fundo — sem apagar os vizinhos.

**Exceções legítimas**

- Visualizador de imagens de um exame (sequência de cortes/fotos do mesmo
  estudo): navegação sequencial é do domínio; ainda assim, miniaturas todas
  visíveis ganham de profundidade decorativa.
- Marketing: fora deste guia.

**Verificação.** Nenhum carrossel em tela clínica; conteúdo alcançável por
rolagem, busca e teclado sem gesto horizontal obrigatório.

---

## #20 — Delete collapse (apagar colapsando) · **ADOTAR**

![Comparativo do ponto 20](imagens-detalhes/20-delete-collapse.png)

_Vídeo: ~2:43. Lista Files: deletar faz a lista saltar no Without; item
esmaece e fecha o espaço no With._

**Regra.** Remover item de lista anima o fechamento do espaço: o item esmaece
e a altura colapsa, e os vizinhos sobem acompanhando. Remoção instantânea faz
a lista pular e o próximo clique acerta o item errado.

**Como reconhecer a violação**

- Item some de um frame para o outro e tudo abaixo salta (layout shift
  causado pelo próprio usuário — unslop #7 aplicado à interação).
- Exclusão sem desfazer e sem animação: nem contexto, nem arrependimento.

**Como fazer**

- Colapso em ~200–280ms: opacidade 1→0 e altura até 0 com `ease-in-out`
  (ou FLIP nos vizinhos). Durante o colapso, a linha não aceita clique.
- Combinar com toast "Item apagado — Desfazer" (#16) por ≥5s; desfazer
  reexpande no lugar original.
- Foco de teclado vai para o vizinho seguinte (ou anterior, se era o último),
  nunca para o `body`.
- Reduced-motion: remoção imediata, mantendo desfazer e foco correto.

**Exceções legítimas**

- Remoção em massa (limpar seleção de 50 itens): colapsar um a um é teatro;
  a lista inteira atualiza de uma vez com confirmação do total.

**No Pluma Health**

- Apagar anexo, modelo, item de lista, pendência concluída: colapso +
  desfazer como padrão. É o par natural do #2 (hold para o irreversível,
  colapso+desfazer para o reversível).

**Verificação.** Apagar no meio da lista: vizinhos sobem sem salto, desfazer
restaura na posição, foco de teclado não se perde.

---

## #21 — Sliding tabs (abas que deslizam) · **ADOTAR**

![Comparativo do ponto 21](imagens-detalhes/21-sliding-tabs.png)

_Vídeo: ~2:51. Abas Day/Week/Month/Year com gráfico de barras: destaque pisca
no Without; desliza no With._

**Regra.** O indicador de aba ativa desliza até a nova aba em vez de piscar de
uma para outra. O movimento mostra direção e distância entre as opções — a
relação espacial que a troca seca esconde.

**Como reconhecer a violação**

- Destaque de aba/segmento que teleporta; conteúdo trocando sem nenhuma
  continuidade visual.
- Indicador animado com `left/width` causando layout a cada frame (o detalhe
  certo implementado do jeito caro).

**Como fazer**

- Pílula/underline posicionada com `transform: translateX()` (+ escala
  horizontal se as larguras diferem), ~180–220ms `ease-out`. Medir a aba ativa
  e animar só `transform` — zero layout shift.
- Cantos concêntricos entre pílula e trilho (#3).
- Teclado: setas movem entre abas, indicador acompanha; `aria-selected`
  correto independentemente da animação.

**Exceções legítimas**

- Abas que são navegação entre páginas muito diferentes: o deslize ainda
  ajuda, mas não fingir que é o mesmo conteúdo — sem crossfade de página.
- Reduced-motion: indicador troca de lugar instantaneamente.

**No Pluma Health**

- Segmentos de período (dia/semana/mês), abas do prontuário, filtros de
  lista: indicador deslizante como padrão do componente de abas em
  `packages/ui`, uma vez só.

**Verificação.** Trocar de aba por clique e teclado: indicador desliza sem
empurrar layout, conteúdo troca sem salto, foco visível o tempo todo.

---

## #22 — Staggered entrance (entrada em cascata) · **CONSIDERAR**

![Comparativo do ponto 22](imagens-detalhes/22-staggered-entrance.png)

_Vídeo: ~2:58. "Plan your next trip": tudo surge junto no Without; cascata
título/texto/botão/imagem no With._

**Regra.** Ao entrar numa tela de apresentação, os elementos chegam em cascata
curta na ordem de leitura (título → texto → ação → imagem), guiando o olho em
vez de despejar o bloco inteiro de uma vez.

**Como reconhecer a violação**

- Cascata em tela de trabalho repetida dezenas de vezes ao dia: cada entrada
  cobra ~400ms de espera decorativa.
- Elemento clicável que só aparece no fim da cascata — o usuário rápido clica
  no vazio ou espera a animação para trabalhar.

**Como fazer**

- Atraso de 40–60ms entre elementos, cada um com fade + subida de 8–12px em
  ~250ms; cascata total ≤500ms. Só na primeira entrada da tela/sessão, nunca
  em retorno de navegação.
- Conteúdo já interativo durante a cascata; nada espera a animação para
  existir no DOM (leitor de tela lê tudo de imediato).
- Reduced-motion: tudo presente no primeiro frame.

**Exceções legítimas**

- Tela clínica de trabalho (agenda, prontuário, atendimento): sem cascata.
  Quem abre a agenda 40 vezes ao dia não precisa ser apresentado a ela.
- Lista longa: cascata por item é proibida; no máximo o bloco da tela.

**No Pluma Health**

- Considerar só em onboarding, tela de boas-vindas e estados vazios de
  primeiro uso. Fora disso, entrada seca e rápida.

**Verificação.** Cascata só onde justificado, total ≤500ms, clique durante a
animação funciona, retorno à tela sem repetir o efeito.

---

## #23 — Optimistic like (UI otimista) · **ADOTAR**

![Comparativo do ponto 23](imagens-detalhes/23-optimistic-like.png)

_Vídeo: ~3:06. Coração com 128 likes: espera o servidor com spinner no
Without; preenche na hora e salva em background no With._

**Regra.** Ação reversível e de baixo risco responde na interface
imediatamente, antes da confirmação do servidor/disco; a persistência acontece
em background. Se falhar, reverte e avisa. Esperar confirmação para ação
trivial cobra latência de rede do usuário e faz o app parecer lento mesmo com
rede boa.

**Como reconhecer a violação**

- Spinner em ação trivial (favoritar, concluir pendência, reordenar) com a
  interface travada até a resposta.
- Otimismo sem rollback: falhou no servidor, a tela continua mostrando o
  sucesso que não houve — mentira de estado, o pior dos dois mundos.

**Como fazer**

- Aplicar localmente na hora; persistir em background; em erro, reverter o
  estado visual **e** mostrar aviso com ação de tentar de novo.
- Idempotência: clicar duas vezes rápido não duplica (desabilitar durante o
  voo ou deduplicar pela operação).
- Estado "pendente de sincronização" discreto quando a persistência demora —
  sem bloquear o uso.
- **Nunca otimista** em ação irreversível ou clinicamente significativa:
  assinar documento, emitir prescrição, apagar sem desfazer. Essas confirmam
  de verdade, com estado de espera nomeado.

**Exceções legítimas**

- Ação cujo resultado depende do servidor para existir (número de protocolo,
  validação de interação medicamentosa): espera nomeada, não otimismo.

**No Pluma Health**

- Favoritar, concluir pendência, reordenar (#14), marcar como lido: otimista
  com rollback. Assinatura, emissão e exclusão irreversível: confirmação
  real, sempre.

**Verificação.** Com rede desligada: ação responde na hora, falha reverte com
aviso e retry; nenhuma ação irreversível mostra sucesso antes da confirmação.

---

## #24 — Error shake (tremida de erro) · **CONSIDERAR**

![Comparativo do ponto 24](imagens-detalhes/24-error-shake.png)

_Vídeo: ~3:13. "Enter code" 4927: só o texto "Wrong code" no Without; campo
treme apontando o erro no With._

**Regra.** Recusa de entrada (código errado, PIN inválido) pode tremer o campo
brevemente para apontar onde está o erro — o olho já está no campo, e texto de
erro longe dele é fácil de perder.

**Como reconhecer a violação**

- Erro só em texto distante do campo; usuário reenvia o mesmo valor sem
  perceber a recusa.
- Tremida longa/repetida, ou tremida como **único** sinal (sem texto, sem
  cor): quem não vê movimento não recebe o erro.

**Como fazer**

- Shake curto: 2 ciclos, amplitude ~6–8px, ~300ms total, uma vez por
  tentativa. Junto: borda vermelha, mensagem de erro legível ao lado do
  campo e `aria-invalid` + `aria-describedby`.
- Não limpar o campo automaticamente se o usuário pode corrigir um dígito;
  selecionar o conteúdo para redigitar rápido quando for código inteiro.
- Reduced-motion: sem tremida — cor + texto + foco no campo.

**Exceções legítimas**

- Erro de formulário longo (vários campos): shake não escala; resumo de erros
  com links para os campos + foco no primeiro erro.
- Erro clínico/de segurança (dose fora da faixa): mensagem persistente e
  específica, nunca só tremida.

**No Pluma Health**

- Considerar em PIN/código de desbloqueio do cofre e códigos de verificação.
  Formulário clínico: erro nomeado no campo, sem teatro.

**Verificação.** Código errado: tremida única + texto + cor, leitor de tela
anuncia o erro, reduced-motion sem movimento.

---

## #25 — Instant tooltips (tooltips instantâneos depois do primeiro) · **ADOTAR**

![Comparativo do ponto 25](imagens-detalhes/25-instant-tooltips.png)

_Vídeo: ~3:21. Barra B I U S A: espera em todo tooltip no Without; espera uma
vez e o resto é instantâneo no With (tooltip "Underline", depois "Strike").
Frame real do estado With: `imagens-detalhes/frames-video/25-bom-instant-tooltips.png`._

**Regra.** O primeiro tooltip espera (~500ms) para não piscar à toa; depois
que um tooltip abriu, os vizinhos abrem instantaneamente enquanto o mouse
passeia pela barra. Atraso por tooltip pune justamente quem está explorando.

**Como reconhecer a violação**

- Cada tooltip cobrando o atraso inteiro; varrer uma barra de ferramentas
  vira sequência de esperas.
- Tooltip instantâneo desde o primeiro: pisca em qualquer passagem do mouse.

**Como fazer**

- Atraso inicial de ~400–600ms; janela de graça de ~300ms após fechar um
  tooltip, durante a qual o próximo abre sem atraso (padrão de Radix/
  Floating UI: `delayDuration` + `skipDelayDuration` — usar o da biblioteca).
- Tooltip também no foco de teclado, sem atraso; `Esc` fecha.
- Tooltip não carrega informação essencial nem ação: se precisa clicar ou é
  indispensável, é popover/rótulo visível (unslop #2/#4).

**Exceções legítimas**

- Botão com rótulo de texto claro: tooltip repetindo o rótulo é texto extra —
  não mostrar.

**No Pluma Health**

- Barras de ferramentas do editor e ícones sem rótulo: atraso inicial + janela
  de graça como padrão do componente de tooltip. Ícone clínico ambíguo ganha
  rótulo visível, não tooltip esperto.

**Verificação.** Passear pela barra: primeiro tooltip espera, seguintes
instantâneos; afastar o mouse por >300ms restaura o atraso; teclado mostra
tooltip no foco.

---

## Checklist final (usar ao adicionar qualquer detalhe)

Copie para a descrição do PR e marque item a item:

- [ ] **Ordem certa:** a tela já passou pelo unslop (remoção) antes de ganhar
      polimento. Detalhe não compensa excesso.
- [ ] **Etiqueta respeitada:** ponto ADOTAR aplicado como padrão; CONSIDERAR
      com problema nomeado no PR; EVITAR NO CLÍNICO ausente de tela de
      trabalho (#11, #13, #19).
- [ ] **Problema nomeável:** o detalhe resolve clique duplicado, perda de
      contexto, tremor, salto ou dúvida de estado — não só "fica bonito".
- [ ] **Não atrasa a tarefa:** animação ≤300ms na maioria dos casos, conteúdo
      legível e clicável durante ela, nenhum pedágio antes do próximo passo.
- [ ] **Não esconde estado:** sucesso/erro/direção existem em texto ou estado
      persistente, não só no movimento.
- [ ] **Reduced-motion:** versão sem deslocamento/escala/tremida testada com
      `prefers-reduced-motion: reduce`.
- [ ] **Teclado e leitor de tela:** gesto tem equivalente (menu, atalho,
      foco), animação não rouba nem perde foco, estados anunciados.
- [ ] **Sem layout shift:** nada empurra vizinhos ao animar (unslop #7);
      números tabulares onde atualizam (#4).
- [ ] **Rollback onde há otimismo:** ação otimista (#23) reverte com aviso se
      a persistência falhar; irreversível nunca é otimista.
- [ ] **Um detalhe por vez:** a tela não ganhou três animações novas no mesmo
      PR sem justificativa individual.

## Ordem de aplicação sugerida no Pluma

Se for aplicar este guia ao app existente, a ordem que mais rende:

1. **Baratos e sistêmicos primeiro:** #4 (tabular-nums), #25 (janela de graça
   do tooltip), #5 (origem de menus), #21 (indicador de abas), #3 (tokens de
   raio concêntrico). Mudança em `packages/ui`, ganho em todo o app.
2. **Feedback e estado:** #16 (pilha de toasts), #20 (colapso + desfazer),
   #23 (otimismo com rollback), #10 (palco do modal). Atacam dúvida de estado
   e clique duplicado.
3. **Proteção proporcional:** #2 (hold para o destrutivo sem desfazer),
   #1 (triângulo seguro onde houver submenu por hover).
4. **Considerar caso a caso:** #6, #7, #8, #9, #12, #14, #15, #17, #18, #22,
   #24 — só com problema observado na tela específica.
5. **Não fazer:** #11, #13, #19 em tela clínica.

## Apêndice — frames reais capturados do vídeo

Capturas da página do post com o vídeo pausado (recorte do player; incluem
headline, pílula Without/With e o título do ponto). São os únicos dois frames
reais obtidos; as imagens comparativas das seções são recriações mais legíveis
dos mesmos exemplos.

| Frame                                                       | Ponto                | Estado         |
| ----------------------------------------------------------- | -------------------- | -------------- |
| `imagens-detalhes/frames-video/01-ruim-safe-triangle.png`   | #1 Safe triangle     | Without (0:03) |
| `imagens-detalhes/frames-video/25-bom-instant-tooltips.png` | #25 Instant tooltips | With (3:27)    |

![Frame real: ponto 1, Without](imagens-detalhes/frames-video/01-ruim-safe-triangle.png)

![Frame real: ponto 25, With](imagens-detalhes/frames-video/25-bom-instant-tooltips.png)

## Fonte e crédito

- Vídeo: "Watch 25 details that make your UX/UI look and feel a little less
  generic", Luckforest (@the_luckforest), 24/12/2026 —
  <https://x.com/the_luckforest/status/2136038606888481261>
- Guia complementar (remover antes de polir): "How to unslop your UI, part 1",
  @gkurttech — [`guia-ui-unslop.md`](guia-ui-unslop.md)
- Este guia é material interno de trabalho derivado do vídeo, com crédito ao
  autor. As telas fictícias (Summer campaign, Sales today, Files, Ceramic mug,
  Lisbon/Kyoto/Oslo/Lima, Good evening, Visitors today, Website redesign,
  Messages, Paid, Plan your next trip, Enter code) são as do vídeo, recriadas
  para estudo. Não redistribuir como conteúdo próprio.
