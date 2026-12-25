# Guia de UI "unslop" — 10 regras para agentes de desenvolvimento

Guia de trabalho para qualquer agente (ou humano) que crie, altere ou revise
interfaces do Pluma Health. Baseado no vídeo **"How to unslop your UI, part 1"**
de @gkurttech (gokhan), publicado em 24/12/2026:
<https://x.com/gkurttech/status/2136014514784989589>

O vídeo lista 10 coisas que fazem uma interface parecer gerada por IA — o
"slop" visual: enfeite que finge ser sistema, texto que finge ser ajuda, selo
que finge ser informação. Este guia transforma cada ponto em regra operável:
o que fazer, como reconhecer a violação no código e na tela, quais são as
exceções legítimas e como verificar.

**Proveniência das imagens.** As imagens comparativas vivem em `imagens/` (10 comparativas + `frames-video/`). As imagens comparativas de cada seção são
_recriações fiéis_ dos exemplos do vídeo (mesmas telas fictícias, mesmos textos,
estados ruim e bom lado a lado), geradas por `gerar-imagens.py` — o download do
vídeo pelo player do X não funcionou, então não foi possível extrair todos os
frames. Os frames reais que conseguimos capturar estão em
`imagens/frames-video/` e citados no apêndice. Onde o vídeo só mostra um dos
estados (ponto 9), isso está dito explicitamente e o contraste é ilustrativo
nosso, não do autor. Os timestamps são aproximados (±1s).

**O que é do vídeo e o que é nosso.** Os 10 títulos, os exemplos e a direção de
cada correção são do vídeo. As seções "como reconhecer", "exceções", "no Pluma
Health" e os checklists são extrapolação nossa para o contexto de um prontuário
clínico — trate como regra do projeto, não como citação do autor.

## Como usar este guia

1. **Antes de criar uma tela ou componente:** leia as 10 regras e o checklist
   final. A maioria das violações nasce na primeira versão, não na revisão.
2. **Ao terminar uma tela:** faça a passada do ponto 5 (criticar e apagar mais)
   e confira o checklist final item a item, na tela renderizada — não só no
   código.
3. **Em revisão/auditoria:** cite a regra pelo número ("viola #6: badge em toda
   linha") e mostre o antes/depois. Regra sem número vira opinião.
4. **Conflito com regra clínica/de segurança:** segurança clínica vence sempre.
   Se uma regra deste guia esconder um alerta que precisa ser visto (alergia,
   interação, valor crítico), a exceção está prevista na própria regra — use-a
   e documente no PR por que ela se aplica.
5. **Onde este guia mora:** `docs/design/guia-ui-unslop.md` (com a pasta
   `imagens/` ao lado), referenciado na tabela "Docs by area" do `AGENTS.md`.
   Agentes devem lê-lo antes de criar ou alterar qualquer interface.

## Princípio por trás dos 10 pontos

Interface boa é a que **remove** decisão, leitura e ruído até sobrar só a
tarefa. Cada elemento na tela cobra um imposto: tempo de leitura, atenção,
espaço, manutenção. Elemento que não paga o imposto sai. Cor, selo, texto e
cartão de estatística só existem se mudarem o que o usuário faz em seguida.

No Pluma isso é ainda mais estrito: quem usa é médico em atendimento, com
paciente na frente. Informação demais na tela atrapalha mais do que ajuda —
essa é uma decisão de produto já registrada, e este guia é a régua dela.

---

## #1 — No colored left borders (sem bordas esquerdas coloridas)

![Comparativo do ponto 1](imagens/01-sem-bordas-coloridas.png)

_Vídeo: ~0:02–0:07. Lista de pedidos da "Marlow Bakery": cada linha com borda
esquerda de uma cor (azul, laranja, verde, roxo, vermelho); depois, a mesma
lista sem cor nenhuma._

**Regra.** Não use cor decorativa em bordas, faixas, fundos de card ou ícones
para "dar vida" a uma lista. Cor é um canal de informação: se ela aparece, o
usuário assume que significa algo (categoria, prioridade, status) e gasta
atenção tentando decodificar. Se não significa nada, é ruído que finge ser
sistema — a assinatura mais reconhecível de UI gerada por IA.

**Como reconhecer a violação**

- `border-left` colorido, `border-l-4` com cores variadas por item, fundo
  pastel diferente por card, ícone de cada linha com uma cor.
- Um array de cores no código (`const colors = [...]`) aplicado por índice.
- A pergunta de teste: _"o que o usuário faz diferente ao ver esta cor?"_ Sem
  resposta concreta, é violação.

**Como fazer**

- Linhas uniformes: mesmo fundo, mesma borda neutra (ou nenhuma), hierarquia
  por tipografia e espaçamento.
- Cor reservada para significado único e consistente em todo o app (ex.:
  vermelho = perigo/atraso, sempre e só isso). Se a cor tem significado,
  ela precisa de legenda ou ser autoevidente — e aí ela vira exceção do
  ponto 6, não decoração de todas as linhas.
- Categoria se comunica com texto (rótulo), não com arco-íris.

**Exceções legítimas**

- Um único destaque semântico consistente: ex. a linha do atendimento em
  andamento, ou um resultado crítico. Um, não cinco.
- Identidade visual fora da área de trabalho (logo, tela de login, marketing).

**No Pluma Health**

- Lista de pacientes/agenda: nada de borda colorida por tipo de consulta,
  convênio ou profissional. Se o tipo importa, escreva o tipo.
- Cards de exame/resultado: cor só para valor fora da faixa que exige ação —
  e aí é alerta (ponto 6), não enfeite.
- Chips de alergia: vermelho porque é perigo real, sempre no mesmo lugar.

**Verificação.** Screenshot da tela em tons de cinza: se nada de informação se
perde, a cor era decorativa e deve sair (ou virar texto).

---

## #2 — Delete extra text (apagar texto extra)

![Comparativo do ponto 2](imagens/02-apagar-texto-extra.png)

_Vídeo: ~0:07–0:11. Formulário "Export transactions" com parágrafo de ajuda
embaixo de cada campo; depois, só rótulos e campos. Frame real do estado bom:
`imagens/frames-video/02-bom-delete-extra-text.png`._

**Regra.** Todo texto de ajuda, subtítulo, descrição de seção e nota de rodapé
precisa justificar a própria existência. Rótulo bom se explica sozinho; texto
que repete o rótulo cobra leitura de todo mundo para ajudar ninguém.

**Como reconhecer a violação**

- Helper text embaixo de campo óbvio ("Selecione a data. Apenas datas dentro
  do período serão incluídas.").
- Subtítulo de tela que repete o título com outras palavras ("Gerencie seus
  pacientes" embaixo de "Pacientes").
- Placeholder que é frase completa, tooltip explicando botão com rótulo claro,
  parágrafo introdutório em modal de formulário.
- Teste: apague o texto e pergunte se algum usuário erraria por causa disso.
  Se não, ele já era extra.

**Como fazer**

- Rótulo curto e específico resolve a maioria: "Data da consulta", não
  "Data" + parágrafo.
- Texto de ajuda só para: formato exigido que não é óbvio, consequência
  irreversível, ou regra de negócio que o usuário não tem como adivinhar.
  Uma frase, não três.
- Informação que só importa uma vez (primeiro uso) vai para onboarding ou
  estado vazio, não fica permanente na tela.
- Erro se explica na mensagem de erro, no momento do erro — não em texto
  preventivo embaixo de todos os campos.

**Exceções legítimas**

- Consequência clínica/legal: "Esta ação assina o documento e não pode ser
  desfeita" fica, mesmo sendo texto extra em termos visuais.
- Campo genuinamente ambíguo para o público (ex.: código de procedimento),
  com exemplo de preenchimento.

**No Pluma Health**

- Formulários de cadastro/consulta: sem helper text por padrão. Se o campo
  precisa de explicação, primeiro tente melhorar o rótulo.
- Telas de configuração: descrição de cada opção só quando o efeito não é
  dedutível do nome da opção.
- Estados vazios: uma frase dizendo o que falta e o botão para resolver —
  não um parágrafo institucional.

**Verificação.** Conte as palavras da tela antes/depois. Meta prática: se dá
para cortar 30% do texto sem perder nenhuma instrução necessária, corte.

---

## #3 — Never nest modals (nunca aninhar modais)

![Comparativo do ponto 3](imagens/03-nunca-aninhar-modais.png)

_Vídeo: ~0:11–0:19. Modal "Create group" com um segundo modal "Discard this
group?" por cima; depois, um único modal "New event" com a escolha de
convidados como lista inline dentro dele._

**Regra.** Um modal por vez. Nada de abrir modal de dentro de modal — nem
confirmação, nem seletor, nem formulário secundário. Modal já é um desvio do
fluxo; modal dentro de modal apaga o senso de lugar: o usuário não sabe onde
está, o que o Esc fecha, o que será descartado e para onde volta.

**Como reconhecer a violação**

- Componente de diálogo renderizado dentro de outro diálogo; dois overlays
  empilhados; `z-index` crescente para "fazer caber".
- Confirmação de descarte como segundo modal sobre formulário em modal.
- Seletor (paciente, medicamento, data) que abre modal sobre o modal atual.

**Como fazer** — alternativas, nesta ordem de preferência:

1. **Inline:** dropdown, lista expansível, combobox ou painel dentro do
   próprio modal (como o exemplo bom do vídeo).
2. **Estado do mesmo modal:** a confirmação substitui o conteúdo do modal
   ("Descartar alterações? [Continuar editando] [Descartar]") em vez de
   empilhar outro por cima. Voltar restaura o formulário intacto.
3. **Página/rota própria:** se o fluxo secundário tem mais de um passo ou
   precisa de URL, ele não é modal — é tela.
4. **Não pedir confirmação:** para ação reversível, execute e ofereça
   "Desfazer" (toast). Confirmação só para o irreversível.

**Exceções legítimas**

- Praticamente nenhuma para empilhar. Alerta de segurança crítico pode
  interromper qualquer coisa — mas ele substitui a tela, não vira terceira
  camada sobre dois modais.

**No Pluma Health**

- Prescrição dentro da consulta: seletor de medicamento inline/combobox, não
  modal sobre modal. Confirmação de interação medicamentosa: estado do mesmo
  fluxo, com o contexto visível.
- Assinatura de documento: fluxo próprio (página ou etapa), nunca modal sobre
  o modal do documento.
- Descartar evolução não salva: confirmação como estado do editor, não
  segundo modal.

**Verificação.** Em qualquer tela, aperte Esc uma vez: deve fechar exatamente
uma camada e você deve saber dizer onde caiu. Se há dois overlays no DOM ao
mesmo tempo, é violação.

---

## #4 — Write plain copy (copy simples e direto)

![Comparativo do ponto 4](imagens/04-copy-simples.png)

_Vídeo: ~0:19–0:23. Tela "Cove" com manchete de marketing vaga e CTA "Begin
your journey"; depois, tela "Files" com rótulos e botões literais ("Upload
files", "Back up now", "Delete forever"). Frame real do estado bom:
`imagens/frames-video/04-bom-write-plain-copy.png`._

**Regra.** Título, botão e rótulo dizem literalmente o que a coisa é e o que
acontece ao clicar. Sem metáfora, sem floreio, sem verbo vago. Se o usuário
precisa interpretar, o copy falhou.

**Como reconhecer a violação**

- Botão: "Começar", "Continuar", "Explorar", "Vamos lá", "Saiba mais" sem
  objeto. O que acontece ao clicar?
- Título aspiracional em tela de trabalho ("Sua jornada de cuidado começa
  aqui" numa lista de pacientes).
- Adjetivo no lugar de informação: "experiência completa", "solução
  inteligente", "de forma simples e intuitiva".
- Teste: mostre só o texto do botão e pergunte "o que acontece se clicar?".
  Resposta errada ou vaga = violação.

**Como fazer**

- Botão = verbo + objeto: "Salvar evolução", "Assinar documento", "Exportar
  PDF", "Excluir paciente". O botão de confirmação repete a ação, nunca só
  "Sim"/"OK" em ação destrutiva.
- Título da tela = nome da coisa ("Agenda", "Pacientes", "Configurações"),
  não slogan.
- Mensagem de erro = o que houve + o que fazer: "Não foi possível salvar.
  Verifique a conexão e tente de novo." Sem "Ops! Algo deu errado 😅".
- Número no lugar de adjetivo: "42 GB de 100 GB usados", não "quase cheio".
- Tom: profissional e neutro. O Pluma é ferramenta de trabalho clínico, não
  marca de lifestyle.

**Exceções legítimas**

- Site comercial e material de marketing podem ter copy de marca — mas mesmo
  lá, botão de ação continua literal.
- Estado vazio de primeiro uso pode ter uma frase acolhedora, desde que o
  botão continue dizendo o que faz.

**No Pluma Health**

- Todo CTA primário passa no teste verbo+objeto. "Nova consulta", "Adicionar
  medicamento", "Gerar receita".
- Alertas clínicos: fato + ação. "Alergia registrada: dipirona." — não
  "Atenção! Verifique informações importantes do paciente."
- Nada de emoji em interface clínica.

**Verificação.** Leia só títulos e botões da tela, em voz alta, sem olhar o
resto: dá para reconstruir o que a tela faz? Se não, reescreva.

---

## #5 — Critique it, then delete more (criticar e apagar mais)

![Comparativo do ponto 5](imagens/05-criticar-e-apagar-mais.png)

_Vídeo: ~0:23–0:28. Tela "Bookings" com cartões de estatística, filtros, selos
e metadados; os supérfluos somem e sobra nome/cabana/data. Frame real do
estado bom: `imagens/frames-video/05-bom-critique-then-delete.png`._

**Regra.** Depois que a tela "funciona", faça uma segunda passada cujo único
objetivo é remover. A primeira versão sempre carrega estatística, filtro,
metadado e atalho "por via das dúvidas". A pergunta de cada elemento é: _que
decisão do usuário depende disto, nesta tela, agora?_ Sem decisão, sai —
mesmo que a informação seja verdadeira e até interessante.

**Como reconhecer a violação**

- Fileira de cartões de estatística no topo de tela cuja tarefa é uma lista
  (total, confirmados, pendentes, receita) que ninguém usa para decidir ali.
- Filtro para uma lista que normalmente tem 5 itens; ordenação que ninguém
  muda; aba que duplica outra tela.
- Metadado decorativo em cada linha ("criado há 3 dias", "última edição por
  fulano") sem uso operacional.
- Dois caminhos para a mesma ação na mesma tela (botão + menu + atalho
  visual), três CTAs primários competindo.

**Como fazer**

- Nomeie a tarefa da tela em uma frase ("ver quem vem hoje e abrir o
  prontuário"). Tudo que não serve a essa frase é candidato a sair.
- Remova em ordem: estatística → filtro → metadado → selo → texto → botão
  secundário. Pare quando remover algo quebrar a tarefa — e volte um passo.
- O que foi removido mas tem valor em outro contexto muda de lugar (relatório,
  detalhe do item, busca), não fica "só por garantia".
- Um CTA primário por tela. Secundários discretos ou em menu.

**Exceções legítimas**

- Informação de segurança que precisa estar visível sem clique (alergias,
  alertas críticos) não entra na poda.
- Densidade alta é legítima quando a tarefa é comparar muitos itens (ex.:
  tabela de resultados laboratoriais) — aí o excesso seria enfeite em volta
  da tabela, não a tabela.

**No Pluma Health**

- Dashboard/agenda: a tarefa é o dia de hoje. Contadores genéricos e gráficos
  decorativos saem; sobra a lista do dia e a próxima ação.
- Prontuário: painéis simultâneos competindo (resumo, histórico, exames,
  prescrição, IA) — o que não é da tarefa atual vira aba, recolhe ou sai.
- Consulta: um fluxo principal visível; ferramentas (calculadoras, modelos)
  sob demanda, não dez painéis abertos.

**Verificação.** Para cada elemento removido, anote no PR o que saiu e por
quê. Se a passada de remoção não removeu nada, ela não foi feita — volte e
seja mais agressivo, ou justifique por escrito por que a tela já está mínima.

---

## #6 — Badges are for exceptions (badges só para exceções)

![Comparativo do ponto 6](imagens/06-badges-so-excecoes.png)

_Vídeo: ~0:28–0:34. Lista "Shipments" com badge colorido em todas as linhas
(Delivered/On time/Delayed); depois, só o "Delayed" mantém selo. Frame real
do estado ruim: `imagens/frames-video/06-ruim-badges.png`._

**Regra.** Badge/pílula colorida marca o que foge do normal e exige atenção.
Se toda linha tem badge, nenhum badge se destaca e o usuário precisa ler
todos para achar o problema — o selo vira decoração (e cai no ponto 1).

**Como reconhecer a violação**

- Badge em >~20% das linhas de uma lista, ou em todas.
- Badge para o estado esperado ("Confirmado", "Ativo", "Normal", "Em dia")
  quando esse é o estado da maioria.
- Status duplicado: a linha já diz "Entregue em 18/12" e ainda ganha selo
  "Entregue".
- Várias cores de badge sem hierarquia (verde, azul, roxo, âmbar) que o
  usuário precisa memorizar.

**Como fazer**

- Estado normal = texto comum ou ausência de marca. A data/status em texto já
  comunica; o selo é para o desvio.
- Defina por lista qual é a exceção que merece selo (atrasado, crítico,
  pendente de assinatura) e só ela ganha destaque — idealmente uma cor de
  alerta consistente no app inteiro.
- Se dois estados merecem destaque, hierarquize: um selo forte (exceção
  grave) e texto para o resto. Nunca um arco-íris de pílulas.
- Contagem no título ("3 atrasados") pode substituir selo repetido quando a
  ação é sobre o conjunto.

**Exceções legítimas**

- Alerta clínico: alergia, valor crítico, interação grave ganham destaque
  sempre — são exceção por definição. Se "todo paciente tem alerta", o
  problema é o critério do alerta, não o selo.
- Estado que muda a ação imediata mesmo sendo comum (ex.: "aguardando
  assinatura" numa fila de documentos) pode ter marca discreta — mas aí os
  outros estados ficam sem marca.

**No Pluma Health**

- Agenda: consulta confirmada é o normal — sem selo. Falta, atraso e encaixe
  são exceção e podem marcar.
- Resultados: valor normal em texto; fora da faixa com relevância clínica
  ganha destaque. "Normal" nunca ganha badge verde.
- Documentos: assinado é o esperado; pendente de assinatura é o selo.

**Verificação.** Olhe a lista por 2 segundos: o item problemático salta sem
ler? Se precisa ler os selos um a um, há selo demais.

---

## #7 — No layout shift (sem deslocamento de layout)

![Comparativo do ponto 7](imagens/07-sem-layout-shift.png)

_Vídeo: ~0:34–0:40. Cartão do hotel "Casa Marea": sem espaço reservado, a
foto carrega e empurra título, datas e botão; com placeholder na proporção
final, nada se move._

**Regra.** Nada na tela pode mudar de lugar depois que o usuário já está
lendo ou prestes a clicar. Conteúdo que chega tarde (imagem, dado, fonte,
banner) entra em espaço reservado com o tamanho final.

**Como reconhecer a violação**

- Imagem sem `width`/`height`/`aspect-ratio`; avatar que empurra o nome ao
  carregar.
- Lista que renderiza vazia e depois "pula" quando os dados chegam; botão
  que desce quando um banner/alerta aparece acima dele.
- Fonte web que troca e reflui o texto; scrollbar que aparece e desloca tudo.
- Teste: rede lenta (throttling) + olho no botão principal. Se ele se move,
  é violação.

**Como fazer**

- Reserve a caixa final: `aspect-ratio` para mídia, altura mínima para
  blocos assíncronos, skeleton no formato do conteúdo (ponto 10).
- Alerta/banner que pode aparecer já nasce com espaço reservado ou entra
  sobreposto sem empurrar o fluxo principal — nunca empurre o CTA para baixo
  no momento do clique.
- Números que atualizam (contador, timer) com largura estável
  (`font-variant-numeric: tabular-nums`, largura mínima).
- Evite inserir elemento novo acima do conteúdo que o usuário está lendo;
  prefira abaixo ou em área própria.

**Exceções legítimas**

- Mudança causada pela própria ação do usuário (expandir um painel que ele
  clicou) é esperada — desde que o que ele clicou não fuja do cursor.
- Redimensionar a janela reflui o layout; isso é responsividade, não shift.

**No Pluma Health**

- Foto/avatar do paciente, imagem de exame e gráfico de evolução: caixa com
  proporção fixa antes de carregar.
- Alerta de alergia/interação: área reservada no topo do prontuário; ele
  aparecer não pode empurrar o botão que o médico ia clicar.
- Lista de consultas do dia: skeleton de linhas, não lista vazia que depois
  salta (ponto 10).

**Verificação.** Grave/recarregue a tela com rede limitada e compare a posição
do CTA primário no primeiro paint e após carregar tudo: mesma posição, ou
correção pendente. CLS (Cumulative Layout Shift) perto de zero onde houver
medição.

---

## #8 — Make the full row clickable (linha inteira clicável)

![Comparativo do ponto 8](imagens/08-linha-inteira-clicavel.png)

_Vídeo: ~0:40–0:46. Lista "Patients" da "Linden Clinic" em que só um linkzinho
"View" à direita é clicável; depois, a linha inteira é o alvo, destacada no
hover de ponta a ponta, com chevron indicando navegação._

**Regra.** Se a linha leva a algum lugar, a linha inteira é o alvo de clique —
não um link "Ver", um ícone ou só o nome. Alvo grande, óbvio e único por
linha.

**Como reconhecer a violação**

- Link "Ver"/"Abrir"/"Detalhes" no fim da linha como único alvo.
- Só o nome clicável, resto da linha morto; cursor não muda sobre a linha.
- Linha com vários botõezinhos concorrentes sem hierarquia (ver, editar,
  excluir, imprimir) todos do mesmo tamanho.
- Alvo de toque menor que ~40px de altura em lista usada no celular/tablet.

**Como fazer**

- Linha inteira como link/botão (semântica correta: `<a>` ou `<button>`, foco
  visível, Enter/Espaço funcionam), hover/foco destacando a linha toda,
  chevron `›` opcional como pista visual — pista, não alvo.
- Ação secundária rara vai para menu `…` no fim da linha; ação destrutiva
  nunca é o clique padrão da linha.
- Se a linha tem ação inline frequente (ex.: confirmar presença), ela é um
  botão próprio e o clique nela não dispara a navegação da linha
  (`stopPropagation` + alvo visualmente distinto).
- Seleção múltipla (checkbox) é área própria e não navega.

**Exceções legítimas**

- Linha que é formulário (campos editáveis inline): aí o clique edita, e
  navegação, se existir, é botão explícito.
- Tabela densa de comparação em que cada célula tem ação própria — raro, e
  precisa ser decisão consciente, não padrão.

**No Pluma Health**

- Agenda e lista de pacientes: clicar em qualquer ponto da linha abre o
  prontuário/atendimento. Sem link "Abrir" no canto.
- Lista de documentos/exames: linha inteira abre o documento; assinar/
  imprimir são ações secundárias em menu ou dentro do documento.
- Android: alvo de toque da linha inteira, altura confortável para uso
  rápido entre atendimentos.

**Verificação.** Passe o mouse/toque por toda a linha: o destaque cobre a
linha inteira e o clique funciona em qualquer ponto (exceto ações secundárias
delimitadas)? Teclado: Tab chega na linha e Enter abre?

---

## #9 — Study real apps (estudar apps reais)

![Comparativo do ponto 9](imagens/09-estudar-apps-reais.png)

_Vídeo: ~0:46–0:52. Este ponto só mostra o estado bom: um checkout completo e
realista da loja "Petal Post" (contato, entrega, pagamento, resumo com total
no botão "Pay $54.00"). O painel esquerdo da imagem é contraste ilustrativo
nosso, não está no vídeo._

**Regra.** Antes de inventar um fluxo ou layout, estude como apps reais e
maduros resolvem o mesmo problema e copie a estrutura. Convenção conhecida
vale mais que originalidade: o usuário já sabe usar o padrão, e o padrão já
sobreviveu a milhões de usuários e aos casos de borda que você ainda não viu.

**Como reconhecer a violação**

- Fluxo comum (cadastro, busca, checkout, agenda, lista com detalhe)
  desenhado "do zero" com ordem de campos, nomes ou gestos inventados.
- Componente que reinventa um padrão consagrado (seletor de data, paginação,
  menu de usuário) com comportamento próprio.
- Decisão de layout justificada por "ficou bonito/diferente", sem referência
  a nenhum produto real.

**Como fazer**

- Para cada fluxo novo, nomeie 2–3 referências reais (produtos que o usuário
  já usa) e anote a estrutura que elas compartilham: ordem das etapas, o que
  fica visível, onde fica a ação principal, como tratam erro e vazio.
- Copie a estrutura e as convenções; adapte conteúdo e identidade visual.
  Desvie só com motivo escrito (requisito clínico, plataforma, dado
  diferente) — desvio sem motivo é slop em potencial.
- Em prontuário, as referências incluem os sistemas que médicos já usam
  (inclusive os ruins: saber o que eles odeiam também é referência) e padrões
  de apps de consumo para busca, lista e formulário.
- Guarde as referências no PR: "estrutura seguindo X e Y; desvio Z porque…".

**Exceções legítimas**

- Fluxo genuinamente novo, sem equivalente real (ex.: proposta de IA com
  revisão médica). Aí o cuidado dobra: protótipo, teste com usuário real e
  os outros 9 pontos como régua.
- Padrão real que viola segurança/acessibilidade: não copie o defeito.

**No Pluma Health**

- Agenda, busca de paciente, prescrição e assinatura têm equivalentes reais
  maduros: partir deles, não da tela em branco.
- O site comercial do Pluma, que já é referência interna de limpeza visual,
  conta como "app real" para tom e densidade — o app clínico deve parecer da
  mesma família.
- Antes de criar componente novo em `packages/ui`, verifique se o padrão já
  existe no design system ou num produto de referência.

**Verificação.** Para cada tela nova, o PR responde: "que produtos reais
fazem isso assim?" Se a resposta é "nenhum, inventei", a tela volta para
estudo — ou o desvio vem justificado.

---

## #10 — Use one skeleton (um skeleton só)

![Comparativo do ponto 10](imagens/10-um-skeleton-so.png)

_Vídeo: ~0:52–0:57. Lista "Messages" mostrando flash de "No messages yet"
enquanto carrega; depois, a lista carregada, com a transição feita por um
único skeleton consistente. O skeleton em si aparece muito brevemente no
vídeo; o verificável é o estado vazio indevido antes e a lista depois._

**Regra.** Carregamento tem um estado visual só: um skeleton que imita o
formato do conteúdo que vai chegar. Nada de flash de estado vazio ("Nenhum
item") antes da resposta, spinner genérico em tela cheia para lista, ou três
indicadores diferentes competindo.

**Como reconhecer a violação**

- "Nenhum resultado" / "Sem mensagens" piscando antes de a busca terminar.
- Spinner central para conteúdo que tem formato conhecido (lista, card,
  tabela).
- Skeleton com formato diferente do conteúdo final (caixas genéricas que
  viram linhas), causando layout shift ao trocar (ponto 7).
- Cada tela com seu próprio estilo de loading inventado.

**Como fazer**

- Um componente de skeleton por formato de conteúdo (linha de lista, card,
  bloco de texto), reutilizado em todo o app — mesmo cinza, mesma animação
  (ou nenhuma), mesmas dimensões do conteúdo real.
- Estado vazio só depois que a resposta chega e confirma zero itens. Durante
  a espera: skeleton. Erro é um terceiro estado, distinto dos dois.
- Carregamento muito rápido (<~200ms) pode não mostrar skeleton nenhum para
  não piscar; carregamento longo mantém o skeleton estável, sem trocar de
  indicador no meio.
- Atualização em segundo plano (refresh) não volta para skeleton: mantém o
  conteúdo atual e indica discretamente que está atualizando.

**Exceções legítimas**

- Ação pontual com espera (salvar, assinar): indicador no próprio botão
  ("Salvando…", desabilitado), não skeleton da tela.
- Processo longo com etapas reais (importação, geração de documento):
  progresso com etapa nomeada é informação, não enfeite.

**No Pluma Health**

- Agenda, pacientes, documentos e resultados: skeleton de linhas no formato
  final, um só padrão em `packages/ui`.
- Nunca mostrar "nenhum paciente" ou "sem consultas hoje" antes de a consulta
  local terminar — em prontuário, estado vazio errado é erro clínico em
  potencial, não só visual.
- Transcrição/IA processando: estado nomeado e estável ("Transcrevendo…"),
  sem trocar de indicador a cada etapa interna.

**Verificação.** Recarregue cada tela com rede/CPU limitadas: aparece um único
skeleton no formato final, sem flash de vazio e sem salto ao chegar o
conteúdo? Os três estados (carregando/vazio/erro) são distinguíveis?

---

## Checklist final (usar em toda tela nova ou alterada)

Copie para a descrição do PR e marque item a item, olhando a tela renderizada:

- [ ] **#1** Nenhuma cor decorativa (borda/fundo/ícone) sem significado único
      e consistente. Teste dos tons de cinza feito.
- [ ] **#2** Todo texto de ajuda/subtítulo justifica existir; cortar 30% foi
      tentado.
- [ ] **#3** Nenhum modal abre de dentro de outro; confirmação é estado do
      mesmo modal, inline ou página.
- [ ] **#4** Títulos e botões literais (verbo + objeto); dá para prever o
      clique só lendo o botão.
- [ ] **#5** Passada de remoção feita e registrada: estatística, filtro,
      metadado e CTA secundário sem decisão associada saíram. Um CTA primário.
- [ ] **#6** Badge só na exceção; estado normal sem selo; o problema salta
      aos olhos em 2 segundos.
- [ ] **#7** Nada se move após o primeiro paint: mídia e blocos assíncronos
      com espaço reservado; CTA imóvel com rede lenta.
- [ ] **#8** Linha que navega é clicável inteira (mouse, toque e teclado),
      com hover/foco de ponta a ponta.
- [ ] **#9** Estrutura copiada de produtos reais nomeados no PR; desvios
      justificados por escrito.
- [ ] **#10** Um skeleton só, no formato do conteúdo; sem flash de estado
      vazio; carregando/vazio/erro distinguíveis.

## Ordem de aplicação numa auditoria

Quando for auditar telas existentes (próxima etapa combinada), a ordem que
mais rende:

1. **#5 + #2 + #6** primeiro — remoção pura: estatística, texto e selo que
   saem sem mudar comportamento. Maior ganho visual por menor risco.
2. **#1 + #4** — cor decorativa e copy: mudança localizada, fácil de revisar
   por screenshot.
3. **#3 + #8** — interação: modais aninhados e alvos de clique exigem mexer
   em fluxo e testar teclado/toque.
4. **#7 + #10** — carregamento: skeleton único e espaço reservado, testados
   com rede limitada.
5. **#9** como critério contínuo: cada correção estrutural cita a referência
   real que está seguindo.

## Apêndice — frames reais capturados do vídeo

Capturas da página do post com o vídeo pausado (recorte do player; incluem
título do ponto e a tela fictícia). Servem como prova visual da fonte; as
imagens comparativas das seções são recriações mais legíveis dos mesmos
exemplos.

| Frame                                                  | Ponto         | Estado                       |
| ------------------------------------------------------ | ------------- | ---------------------------- |
| `imagens/frames-video/00-recapitulacao-final.png`      | recapitulação | lista dos 10 títulos (~0:58) |
| `imagens/frames-video/02-bom-delete-extra-text.png`    | #2            | bom (0:10)                   |
| `imagens/frames-video/04-bom-write-plain-copy.png`     | #4            | bom (0:22)                   |
| `imagens/frames-video/05-bom-critique-then-delete.png` | #5            | bom (0:27)                   |
| `imagens/frames-video/06-ruim-badges.png`              | #6            | ruim (0:30)                  |

![Frame real: recapitulação final](imagens/frames-video/00-recapitulacao-final.png)

## Fonte e crédito

- Vídeo: "How to unslop your UI, part 1", @gkurttech (gokhan), 24/12/2026 —
  <https://x.com/gkurttech/status/2136014514784989589>
- Este guia é material interno de trabalho derivado do vídeo, com crédito ao
  autor. As telas fictícias (Marlow Bakery, Cove, Northpier Freight, Casa
  Marea, Linden Clinic, Petal Post, Brightwell Tutoring) são as do vídeo,
  recriadas para estudo. Não redistribuir como conteúdo próprio.
- Se sair a "part 2", este guia ganha uma segunda parte em vez de ser
  reescrito.
