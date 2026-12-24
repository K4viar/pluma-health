# H — Verificação adversarial dos achados altos (A–F)

Snapshot conferido: `repo/` em `bad2f74` (dev). Método: para cada achado de
severidade alta dos relatórios A–F, a evidência arquivo:linha citada foi
reaberta no código, com busca ativa de guards, listeners, cache compartilhado,
polling e estados alternativos que pudessem invalidar o achado; a severidade
foi rejulgada pela régua do guia (`guia-ui-unslop.md`) e pelo impacto na
tarefa (bloqueio/perda/estado falso > violação de forma > ruído visual).
Somente leitura; nenhum código alterado.

**Nota de escopo:** o pedido falava em "10 achados médios (2 por relatório)";
com 6 relatórios são 12. Amostramos 2 por relatório (12 no total), os
primeiros médios de cada um.

## Contagens

### Altos conferidos: 53

| Área | Altos | Confirmado | Confirmado c/ ressalva | Rebaixar | Refutado | Sobrevivem como alta |
|---|---|---|---|---|---|---|
| A shell/auth/dashboard/agenda | 8 | 1 | 3 | 4 | 0 | 4 (A-01, A-02, A-03, A-06) |
| B pacientes/prontuário | 3 | 0 | 1 | 2 | 0 | 1 (B-11) |
| C consulta/documentos | 3 | 0 | 1 | 2 | 0 | 1 (C-02) |
| D biblioteca/assistente/MedCalc | 7 | 1 | 1 | 4 | 1 | 2 (D-02, D-04) |
| E configurações/impressão/captura | 12 | 0 | 3 | 8 | 1 | 3 (E-04, E-05, E-07) |
| F Android | 20 | 2 | 10 | 8 | 0 | 12 |
| **Total** | **53** | **4** | **19** | **28** | **2** | **23** |

Ou seja: **menos da metade dos "altos" (23/53) sustenta severidade alta.**
28 descem (quase todos para média; E-03, E-10 e E-11 para baixa) e 2 são
refutados (D-03, E-01). No Android, os 20 altos são na verdade ~9 problemas
únicos (duplicações internas abaixo); corrigindo primitivas, vários IDs
fecham juntos.

### Amostra de médios: 12 (2 por relatório)

| Veredito | Qtd | IDs |
|---|---|---|
| Confirmado (média mantida) | 2 | B-03, E-14 |
| Confirmado com ressalva (média mantida) | 4 | C-03, C-04, D-08, F-06 |
| Rebaixar p/ baixa | 5 | A-07, A-08, B-02, E-13, F-05 |
| Refutado | 1 | D-09 |

Metade da amostra sustenta a média; a outra metade desce ou cai. Detalhe:
E-14 (médio confirmado, "nenhum conflito" falso durante a espera do delta) é
mais grave que vários altos rebaixados e deveria subir na fila — a amostra
mostra que a calibração falha nos dois sentidos, não só inflando.

## Refutações e rebaixamentos que mais importam

1. **Guard pai ignorado é o erro sistemático mais grave.** `VaultAccessGate`
   + `SessionLayout` só montam rotas com sessão/cofre já resolvidos, com as
   mesmas query keys. Isso **refuta D-03** (tela em branco do chat é
   inalcançável) e **E-01** (admin nunca vê "Seção restrita" com sessão
   pendente), derruba o núcleo de **E-03** (sem flash de defaults falsos no
   painel do cofre; sobra erro de mutação sem exibição → baixa), metade de
   **E-02**, a amostra **D-09** (refutada) e a sequência de 4 loadings de
   **A-07** (inalcançável → baixa). Qualquer outro achado cuja premissa seja
   "sessão/permissão ainda carregando dentro da rota" deve ser reexaminado
   antes de entrar em backlog.
2. **"Alta" foi usada para violação de regra, não impacto.** Modal aninhado
   com Esc/foco/retorno tratados por `<dialog>` nativo (A-35, C-01, D-01,
   F-18, F-48), badge no estado normal (A-36, D-05, D-06, E-10, F-04) e
   densidade de tela administrativa ocasional (E-08, E-09, F-52) são reais,
   mas localizados/reversíveis/sem perda — média. As altas que sobrevivem
   têm dano concreto: bloqueio na entrada (A-01, A-02), segurança silenciosa
   (A-03, A-06), perda de trabalho (D-02), afirmação falsa sobre autorização
   (D-04), estado falso acionável (E-04, F-21), decisão sem identificação
   (E-07, F-54), diluição de alerta clínico (B-11, F-16) e densidade da tela
   principal de trabalho (C-02, F-19, F-20, E-05).
3. **Escopo superestimado em flashes e contagens.** A-01 no nativo é resgatado
   pelo listener de erro (só 4xx incomum cai no loading eterno); D-07 só na
   primeira busca fuzzy da sessão; F-51 "até 6 badges" é inalcançável (máx.
   5, só em modelos); B-16 contou 7 painéis onde há 8, mas subestimou as
   mitigações; F-23 chama de alvo pequeno um botão de 44dp. Nenhum fato
   central caiu por isso, mas a correção proposta às vezes mira o alvo
   errado (B-02: trocar tons, não remover o campo Cor).

## Tabelas por área (veredito + evidência conferida)

As tabelas abaixo são o registro completo da verificação, área a área,
incluindo a amostra de médios de cada relatório.


---

## Área A

# Revisão adversarial — Área A (altas A-01..A-06, A-35, A-36 + amostra A-07, A-08)

- Snapshot conferido: `repo` em `bad2f74` (git rev-parse). Caminhos relativos a
  `apps/web/src`, salvo indicação. Cada evidência foi aberta no código, com
  busca de guards/listeners/estados alternativos que pudessem invalidar o achado.
- Régua: `guia-ui-unslop.md` #1–#10; severidade julgada por impacto na tarefa
  (bloqueio/risco > ruído visual) e consistência interna do próprio relatório A.

| ID | Veredito | Evidência conferida | Justificativa |
|---|---|---|---|
| A-01 | CONFIRMADO COM RESSALVA (alta mantida) | Clínico: `features/auth/login-page.tsx:37-42` queries sem `isError`; `:110-111` só `isPending` → "Carregando acesso local..."; `:212-213` fallback "Carregando perfis locais..."; `features/use-login-profile.ts:29-32` sem data → `select` com 0 perfis. Gate não resgata: `components/vault-access-gate.tsx:181-182` exclui `setup`/`authProfiles` do listener de falhas. Nativo: `features/native-vault/layout.tsx:384-388,436,570-571` idem, **mas** `:91-110` listener trata erro `nativeVault` 0/≥500 → `transportFailed` → `:182-198` "Servidor indisponível" + "Tentar novamente". | Núcleo verdadeiro no login clínico: erro de setup (profiles fica `enabled:false`, `isPending` eterno em `:110`, nem chega ao `:212`) ou de perfis vira "carregando" eterno sem retry — violação direta do #10 (erro≠carregando) na tela de entrada, impacto alto. Ressalvas: (1) no nativo, o caso comum (rede/5xx) **é** tratado pelo listener; só 4xx ≠401/423 ou erro de decode caem no loading eterno — o relatório erra ao dizer "idem" sem essa distinção; (2) pré-condição estreita (cofre/sessão OK no gate, só setup/perfis falham; servidor fora já é barrado antes pelo gate) e recarregar a página é workaround, mas a copy mente sobre o estado, o que sustenta a alta. Google (`login-page.tsx:108`) e pareamento (`:310`) visíveis não resolvem login local. |
| A-02 | CONFIRMADO COM RESSALVA (alta mantida) | Gate: `components/vault-access-gate.tsx:116-123` sessão `retry:false` + `refetchInterval` 5s/60s; `:200-206` `ready` exige `session.isSuccess`; `:283-291` não-ready → "Verificando acesso"; listener `:163-198` só 0/401/423 (0→frozen→tela de reconectar `:232-249`). Gate envolve `/login`: `components/app-shell.tsx:758-766`. **Parte refutada:** `app-shell.tsx:77-112` — `SessionLayout` só monta como filho do gate quando `ready` (sessão já `isSuccess`, mesma `queryKeys.session`), logo `isLoading`/redirect-por-erro ali são praticamente inalcançáveis na entrada; erro posterior de refetch mantém `data` anterior e quem volta é a tela do gate, não spinner/redirect do shell. | Erro persistente 500/timeout-sem-status da sessão = "Verificando acesso" eterno sem erro nem botão, inclusive em rota pública — #10/#4, bloqueio total com copy enganosa, alta se sustenta. Ressalvas: há auto-retry invisível (`refetchInterval:122`), então transitório se cura sozinho; 0/401/423 têm tratamento. A evidência do `app-shell.tsx` deve sair do achado (código defensivo morto nesse fluxo, não um segundo sintoma). |
| A-03 | CONFIRMADO (alta mantida) | `features/native-vault/access-form.tsx:253-264` `password: masterPassword.slice(0,128)`; formulário `:339-365` só "Senha mestra (mínimo 12)" `maxLength=1024` (`:348`), nenhuma menção a senha de perfil; login cobra "Senha do perfil" (`features/auth/login-page.tsx:134,269`). Nenhum texto no onboarding/receibo avisa a reutilização (busca no arquivo). | Decisão de segurança escondida: reuso mestra=perfil sem consentimento informado (#4 no ponto mais sensível) e truncamento silencioso >128 chars cria senha de perfil que o usuário desconhece — a mestra que ele digitará no login falhará. Atenuante que não derruba: no caso comum (≤128) a senha que ele acabou de criar funciona no login, então o dano imediato é confusão + reuso, não lockout; lockout só no caso raro >128. Alta pelo caráter de segurança/irreversibilidade percebida, não pela frequência. |
| A-04 | REBAIXAR p/ média | Becos reais: `access-form.tsx:515-527` metaMissing sem botão; `:207-215` managed sem retry/contato. **Mas:** status tem polling — gate `vault-access-gate.tsx:81` `refetchInterval` 1,5s/30s e nativo `layout.tsx:52` 1,5s — as telas se recuperam sozinhas quando o ambiente/arquivo volta, sem retry manual. Não há API/UI de restaurar/inicializar cofre no escopo (busca por restore nos arquivos do cofre: nada), e managed por definição não se desbloqueia localmente (`layout.tsx:270` esconde até o "Trancar" quando managed). | O defeito real é copy: mandar "restaure/inicialize/contate o suporte" sem dizer onde/como (#4). Mas "beco sem saída em emergência" é inflado: são estados de desastre fail-closed, raros, sem ação local legítima a oferecer (botão de restaurar inexistente seria promessa falsa; retry é redundante com o polling). Correção certa é menor que a proposta: dizer onde fica o suporte/onde restaurar o arquivo e que a tela atualiza sozinha. Média. |
| A-05 | REBAIXAR p/ média | Divergências reais: nativo sem pinLocked/tentativas (`layout.tsx:381-578` vs `login-page.tsx:216,246`; `use-login-profile.ts:17-19` só troca p/ senha em silêncio), sem `PasswordRecoveryHelp` (`login-page.tsx:315`), perfil selecionado vira primário (`layout.tsx:481-495`), setup nativo sem confirmação (`layout.tsx:350-360`), PIN 1–3 dígitos submetível (`:361-375`, botão só `isPending`) e `onSettled` limpa tudo também no erro (`:312-318`) vs clínico `setup-page.tsx:80-90,102-106`. **Contra a alta:** nenhum link do shell clínico para `/vault` (só `app-shell.tsx:761` desvia a rota; links `/vault/*` são da nav nativa `:416-418`) — são entradas separadas, o usuário não alterna entre os dois logins no uso normal; ambos os setups são caminho de fallback (onboarding já cria perfil, `access-form.tsx:255-261`). | Duplicação e divergência existem (#5/#9) e os danos concretos (PIN removido sem aviso, campos limpos no erro, senha sem confirmação) merecem correção — mas são danos médios, em fluxo secundário/fallback, sem bloqueio nem risco clínico direto. Alta aqui igualaria duplicação de código a login travado (A-01/A-02). Média, mantendo a correção mínima proposta (portar avisos + não limpar no erro). Nota: clínico também não mostra mensagem de PIN inválido no setup (`setup-page.tsx:91-101`, só `aria-invalid`), só bloqueia o submit. |
| A-06 | CONFIRMADO COM RESSALVA (alta mantida) | Sem render de erro: mutações `app-shell.tsx:179-234`, nenhum `.error` renderizado no arquivo; menu só `disabled` (`:596-606`); header tem pending "Bloqueando…" (`header-status-bar.tsx:532`). Nativo tem banner (`layout.tsx:277-284`). **Feedback indireto que o relatório omite:** bloquear sessão limpa sessão/estado privado antes da chamada (`app-shell.tsx:182-194`) e no erro o cleanup revalida sessão (`:199-210`) — se o servidor não trancou, o usuário **volta visivelmente ao app**; trancar cofre com erro 0/401/423 cai no listener do gate (`vault-access-gate.tsx:186-193`, mutação sem `mutationKey` não é excluída) → tela "Conexão protegida interrompida". | "Nada acontece" é falso para sessão e para erro de rede do cofre. O resíduo verdadeiro é o pior caso: trancar cofre falha com 500 → sessão local já zerada (`:224-226`), usuário cai no login achando que trancou, mas o cofre segue desbloqueado no servidor, sem nenhum aviso. Falha silenciosa de lock com aparência de sucesso = risco de segurança, alta se sustenta por esse caminho, não pelo enunciado genérico. Correção do relatório (toast/banner) continua certa. |
| A-35 | REBAIXAR p/ média | Modal sobre modal real: `features/agenda/new-appointment.tsx:188,196` picker dentro de `ScheduleDialog` (`schedule-controls.tsx:26-40`, `showModal()`); cadastro via portal (`schedule-controls.tsx:176-192`) abre `RegistrationDrawer` → `Drawer`/`Modal` com segundo `showModal()` (`packages/ui/src/primitives/dialog.tsx:27-36`). **Mitigações presentes:** Esc fecha só a camada do topo (top layer nativo; `onCancel` do `ScheduleDialog:35-36` ignora cancel de filho), foco inicial/restauração no Modal (`dialog.tsx:29-36`), retorno automático com paciente selecionado e foco restaurado no picker (`schedule-controls.tsx:109-113,184-188`), estado do agendamento preservado embaixo. `canRegister` só com `patients:write` (`agenda/index.tsx:58`) e só após busca sem resultado (`schedule-controls.tsx:160-174`). | Viola #3 na forma, mas o dano que o #3 quer evitar (perder lugar, Esc ambíguo, descartar o formulário) está tratado pela implementação — é o padrão "criar relacionado sem perder o formulário", comum em apps reais (#9). Alta é desproporcional frente a A-01/A-02/A-06 (bloqueio/risco). Média: vale migrar p/ etapa do mesmo drawer por consistência, sem urgência. |
| A-36 | REBAIXAR p/ média | Badge em toda linha: `features/agenda/appointment-actions.tsx:25-34,172` (Agendado slate, Em atendimento blue, Concluído green, Cancelado/Faltou red); dashboard soma Atrasado/Próximo (`features/dashboard/today-queue.tsx:112-113`) — máx. 3 selos (Agendado+Atrasado+Próximo). Atenuantes: tom do estado majoritário é neutro (`components/ui/primitives.tsx:191-207` slate = borda/fundo muted, selo de 11px), status muda a ação disponível na linha (Atender/Retomar/Desfazer, `appointment-actions.tsx:173-249`), Atrasado âmbar continua distinguível. | Violação real do #6 — o guia cita agenda explicitamente ("consulta confirmada sem selo") — mas é ruído visual sem bloqueio, erro ou risco; e o próprio relatório trata o mesmo padrão como média em A-10 (popover), A-38 (chips) e A-46 (waitlist). Alta é inconsistente internamente e inflada. Média. |
| A-07 (amostra) | REBAIXAR p/ baixa | Sequência de 4 é inalcançável no fluxo normal: gate "Verificando cofre" (`vault-access-gate.tsx:251-259`) → "Verificando acesso" (`:283-291`), ambos no mesmo frame `Gate` (`access-form.tsx:78-114`) com `ArcRings` (work/load); "Carregando sessão..." (`app-shell.tsx:79-90`) não aparece porque o gate só libera com sessão `isSuccess` na mesma queryKey; dashboard `/` é import eager (`router.tsx:18,153-157`), sem `PageSkeleton` — skeleton só em rota lazy/deep-link, com preload por intenção (`router.tsx:98-129,400`). 16 `ActivityKind` conferem (`primitives.tsx:214-230`), mas mapeiam p/ 5 famílias de ícone. | Sobram 2 telas de gate com títulos de etapa reais (cofre≠sessão; exceção de etapa nomeada do #10) no mesmo frame — troca de título, não de layout/indicador. O achado como escrito (3–4 loadings, shift a cada troca) não se sustenta; resíduo é cosmético (unificar título/ícone do gate). Baixa. |
| A-08 (amostra) | REBAIXAR p/ baixa | `components/page-skeleton.tsx:4-27` genérico (título+2 botões+2 painéis) em toda rota lazy (`router.tsx:459` RouteSuspense; MedCalc `:259,269,280`); `ListSkeleton` existe (`page-skeleton.tsx:29-43`) e é usado p/ dados de lista. Atenuantes: skeleton é só do chunk JS (local), com preload em hover/foco (`router.tsx:98-129,400` `defaultPreload:"intent"`), dentro do shell já estável (sidebar/header não se movem), dashboard não usa; formato título+ações+painéis aproxima várias telas reais. | Formato não imita lista/calendário/formulário (#10/#7) — verdade formal, impacto prático baixo: espera curta, sem CTA deslocado (nada clicável ainda), shell fixo. Média inflada; skeleton por formato é melhoria de polimento. Baixa. (O caso mais forte de formato errado já está em A-39, skeleton de lista no calendário, esse sim sobre dados.) |

## Contagens

- Revisados: 10 (8 altas + 2 médias amostradas).
- CONFIRMADO: 1 (A-03). CONFIRMADO COM RESSALVA: 3 (A-01, A-02, A-06) — altas mantidas.
- REBAIXAR: 6 — A-04, A-05, A-35, A-36 (alta→média); A-07, A-08 (média→baixa).
- REFUTADO: 0 (nenhum achado é falso no núcleo; duas evidências parciais caem:
  a parte `app-shell.tsx` do A-02 e o "idem" nativo do A-01).
- Altas que sobrevivem: 4 de 8 (A-01, A-02, A-03, A-06) — todas de
  bloqueio/segurança na entrada; as 4 rebaixadas são ruído/duplicação/forma
  (badges, modal aninhado mitigado, dois logins, beco de desastre com polling).

## Padrão observado

O relatório A acerta os fatos de código (todas as linhas citadas existem e dizem
o afirmado), mas infla severidade quando o padrão visual é o exemplo literal do
guia (A-36 badges, A-35 modal) e subestima guards fora do arquivo citado
(listeners de erro em `layout.tsx`/`vault-access-gate.tsx`, polling de status,
cache compartilhado de sessão, preload de rota). Severidade alta deveria ficar
reservada a bloqueio de tarefa ou risco de segurança silencioso.


---

## Área B

# Revisão adversarial H — área B (pacientes/prontuário)

Snapshot conferido: `bad2f74` em `~/workspace/pluma-ui-auditoria/repo`
(`git rev-parse --short HEAD` = `bad2f74`). Somente leitura de código;
nenhuma renderização executada. Caminhos abaixo relativos a
`apps/web/src/` salvo indicação contrária. Régua de severidade do
relatório B: alta = atrapalha a tarefa principal ou dilui alerta
clínico; média = ruído recorrente; baixa = polimento. Amostra: os 3
altos (B-01, B-11, B-16) + os 2 primeiros médios na ordem do
relatório (B-02, B-03).

| ID | Veredito | Evidência conferida | Justificativa |
|---|---|---|---|
| B-01 (alta, #8) | **REBAIXAR p/ média** | `features/patients/patient-directory.tsx:96-98` hover na `<tr>` inteira, sem `onClick`/`cursor-pointer` na linha; único link é a célula do nome `:116-138`; contato `:140-142` e grupos `:143-149` mortos (colunas `w-1/4` cada, `:83-88`). Mitigações no mesmo arquivo: o link cobre avatar+nome+idade+badges mobile (`:120-137`, alvo grande, foco visível `:120`), contato/grupos somem no mobile (`hidden … md:table-cell` `:140`, `hidden … sm:table-cell` `:143`) deixando a célula clicável dominante, e há caminho alternativo "Abrir prontuário" no menu (`:157-159`). | Fato confirmado, severidade inflada. O hover promete mais do que entrega (violação real do #8, cujo exemplo no guia é justamente lista de pacientes), mas o custo é um clique morto seguro — sem abrir paciente errado, sem bloquear a tarefa: nome é alvo grande e óbvio, teclado funciona, menu duplica o destino. Não "atrapalha a tarefa principal" no grau de um alerta diluído (B-11); é atrito recorrente = média pela régua do próprio relatório. O relatório também admite (§4) que a percepção do hover como clicável é inferida, não testada. Correção continua válida e barata de priorizar dentro das médias. |
| B-11 (alta, #6+#1) | **CONFIRMADO COM RESSALVA** (alta mantida) | `features/patient-detail/patient-header.tsx:161` idade em `<Badge tone="blue">` (tom `border-clinical-info/25 bg-clinical-info-surface`, `components/ui/primitives.tsx:203`); chips em `:297-315` (vermelho/âmbar/azul/verde) com tons semânticos em `:598-603` e texto "sem registro" quando vazio em `:604` — ou seja, alergia vazia em `bg-clinical-danger-surface`, alerta vazio em warning, medicamento em success. Ressalvas ao relatório: (a) não é incondicional — só com `safetyState === "ready"` (`:295`; erro/carregando substituem, `:326-338`); (b) alergia **presente** não fica na fileira `:297-315`: sobe para junto do nome na fileira sticky em `lg` (`:162-166`, sticky `:147`), e a fileira de baixo só mostra o chip de alergias quando vazio (`:298-300`). | Núcleo confirmado e é o alto mais sólido dos três: no estado mais comum (sem alergia/alerta), vermelho e âmbar aparecem sempre, em todo paciente, sem exceção clínica — treina ignorar exatamente as cores que o guia reserva a perigo (#1, #6: "Normal nunca ganha badge verde"; aqui medicamento comum ganha verde e idade ganha azul). A ressalva (b) mitiga parcialmente — alergia real muda de lugar e ganha destaque posicional — mas não derruba: o olho ainda vê vermelho em 100% dos prontuários, e a distinção vazio/presente depende de ler o texto e notar a posição. Diluição de alerta clínico = alta pela régua. Correção do relatório (chip só com registro; idade em texto) segue válida; só a descrição da evidência precisa do ajuste de posição/guard. |
| B-16 (alta, #5) | **REBAIXAR p/ média** | Contagem do relatório está errada para menos: são **8 painéis**, não 7 — Resumo clínico `patient-overview.tsx:446`, Próximos passos `:542`, Sinais vitais `:683`, Segurança `:785`, Resultados `:857`, Últimos atendimentos `:944`, Documentos `:988`, Cadastro `:1094`; nav "Ir para" com 7 atalhos (`:322-330`, render `:420-438`; o resumo em si fica fora da lista). Duplicações conferidas: narrativa alergias/medicamentos `:462-466` × painel Segurança `:785-850` × chips do header; prévia Cadastro `:1094-1143` × aba Cadastro; Documentos `:988-1087` × abas receitas/exames/atestados (links `tabAction` `:997,1013,1033,1053`). Mitigações que o relatório subestima: grade de 2 colunas em `xl` (`:439`, `:778`), prévias limitadas (`PreviewList` limite padrão 4, `:140-154`; documentos limite 3, `:204-210`; atendimentos limite 3, `:977`; segurança limite 3 exceto alergia/alerta, `:825-829`), gerenciamento atrás de disclosures fechados (`:479-488`, `:834-846`), nav colapsada em `details` no mobile (`:425-437`). | Fatos confirmados (até piores na contagem), severidade não. Resumo longitudinal é, por desenho, uma tela de síntese — prévia com link para a aba dona do dado é camada legítima de overview, não duplicação pura; segurança repetida tem exceção clínica prevista no #5. A nav de atalhos é mitigação da página longa, não agravante: cortá-la sem cortar painéis piora a navegação. E o próprio relatório declara (§4) a densidade percebida "não verificável só pelo código… hipótese a validar com screenshot" e marca a correção como "decisão de produto" (esforço G) — hipótese de produto sem render nem evidência de falha de tarefa não sustenta alta. É ruído/excesso recorrente real (#5) = média, a decidir com screenshot e dados reais; os candidatos a corte (Cadastro, Documentos) continuam os certos. |
| B-02 (média, #1+#6) | **REBAIXAR p/ baixa** | `features/patients/patient-groups.tsx:9-14` tons sage/blue/rose/amber reutilizando superfícies semânticas (`rose` = `bg-clinical-danger-surface` `:12`, `amber` = warning `:13`, `sage` = success `:10`), badge em `:21-27`, campo "Cor" no editor `:165-172` (padrão `sage`, `:119`). Exageros do relatório: badge só aparece para paciente **com** grupo (`memberships.get(patient.id)?.map`, `patient-directory.tsx:133,145`), não "em toda linha"; o "duplicado no mobile" (`:132-136` × `:143-149`) é alternativa responsiva (`sm:hidden` × `hidden sm:table-cell`), nunca os dois ao mesmo tempo; nenhum uso em estado 57 (busca de `GroupBadge`/`groupTone` em `apps/web/src` só encontra directory, filters e o próprio arquivo). A mesma cor aparece na pill de filtro (`patient-filters.tsx:90-102`), casando filtro↔linha. | Violação parcial do #1: a cor é código de identidade **escolhido pelo usuário** e consistente entre filtro e linha — tem significado (reconhecer o grupo de relance), não é arco-íris por índice. O problema real é estreito: reutilizar superfícies de perigo/aviso/sucesso para categoria administrativa. Mas na lista de pacientes não há alerta clínico na mesma tela para o rosa "competir" — a competição alegada não se materializa onde o badge vive; texto é `text-clinical-text`, não tinta de perigo. Sem grupos criados, nada aparece. Polimento (trocar as superfícies semânticas por tons neutros de categoria) = baixa; remover o campo Cor destrói código que o usuário criou, correção desproporcional. |
| B-03 (média, #5) | **CONFIRMADO** (média mantida) | `features/patients/patient-filters.tsx:41-141` painel sempre aberto, sem `details`/colapso nem guard de visibilidade: fileira busca+ordenação `:45-77`, fileira de grupos `:78-115`, fileira de completude com 4 pills e contagem `:116-135`. Sem nenhum grupo, a fileira do meio continua existindo ("Todos os grupos" `:79-89` + "Novo grupo" `:104-109`); completude aparece mesmo com contagens zeradas (só desabilita sem `counts`, `:126`, mostrando "–" `:132`). Painel renderizado incondicionalmente acima da lista em `features/patients/index.tsx:82`. | Tentativa de derrubar falhou: não há estado alternativo que esconda o painel. Ressalva menor que não muda o veredito: completude não é ruído puro — contagem de sem-telefone/sem-nascimento é dado acionável de saneamento, e grupos são filtro real de quem os usa; esconder tudo atrás de "Filtros" cobra clique de quem filtra todo dia. Mas três fileiras permanentes (com bordas, `p-4`, `gap-4`) antes da primeira linha de paciente, para a tarefa dominante "buscar e abrir", é exatamente o excesso do #5, recorrente a cada visita = média. Correção mais cirúrgica que a do relatório: manter busca+grupos, recolher só completude (ou mostrá-la só com faltantes > 0). |

## Contagens

- Revisados: 5 (3 altos + 2 médios amostrados).
- CONFIRMADO: 1 (B-03).
- CONFIRMADO COM RESSALVA: 1 (B-11 — alta mantida, evidência corrigida).
- REBAIXAR: 3 (B-01 alta→média, B-16 alta→média, B-02 média→baixa).
- REFUTADO: 0 — nenhum fato central caiu; os erros encontrados foram
  de contagem/posição (B-16: 8 painéis, não 7; B-11: alergia presente
  muda de fileira; B-02: badge não é em toda linha nem duplicado no
  mobile), não de existência do problema.
- Altos que sobrevivem como altos: 1 de 3 (só B-11).

## Pontos mais importantes

1. **B-11 é o único alto que se sustenta** e o mais importante da
   área: vermelho/âmbar/verde/azul permanentes no header, inclusive
   para "sem registro", diluem o canal de alerta clínico. A mitigação
   existente (alergia presente sobe para a fileira sticky junto ao
   nome) ajuda, mas não resolve o treino de ignorar vermelho.
2. **B-01 e B-16 são problemas reais com severidade inflada.** B-01
   custa um clique morto seguro com alvo principal grande; B-16 é
   hipótese de densidade que o próprio relatório admite não ter
   validado em tela, sobre uma tela cuja função é sintetizar.
   Tratá-los como altos ao lado de B-11 achata a priorização.
3. **B-02 mira o alvo errado:** o defeito é reutilizar superfícies
   semânticas (danger/warning/success) para grupos, não a existência
   de cor escolhida pelo usuário casando filtro e linha. Trocar os
   tons resolve; remover o campo Cor, não.
4. **B-03 confirmado sem guard que o salve** — painel de filtros
   sempre aberto é fato; a correção deve preservar busca+grupos e
   recolher só a completude.


---

## Área C

# Revisão adversarial — Área C (consulta e documentos)

- **Snapshot conferido:** `repo/` em `bad2f74` (confirmado via `git rev-parse --short HEAD`).
- **Escopo:** tentar derrubar os 3 achados altos do relatório C (C-01, C-02, C-17) + amostragem dos 2 primeiros médios (C-03, C-04). Somente leitura de código; caminhos relativos a `repo/`.
- **Resultado:** 0 CONFIRMADO puro · 3 CONFIRMADO COM RESSALVA · 2 REBAIXAR · 0 REFUTADO. Dos 3 altos, **só 1 (C-02) sustenta severidade alta**; C-01 e C-17 são reais, mas médios. Os 2 médios amostrados (C-03, C-04) sustentam média como padrão, com ressalvas de escopo/condição.
- **Precisão das citações do relatório C:** boa no essencial, com deslizes menores de linha (detalhados por achado): botão do C-01, faixas do C-02, linha do dock no C-03 e badge do modal de conclusão no C-04 (l.95, não l.73). Nenhum deslize muda o fato afirmado.

| ID | Veredito | Evidência conferida | Justificativa |
|---|---|---|---|
| C-01 | **REBAIXAR p/ média** (violação real de #3; alta não se sustenta) | `apps/web/src/features/encounters/print-preview-modal.tsx:117-125` (`<dialog id="encounter-print-preview">` com `showModal()` na l.120), botão "Entregar ao paciente" em `:147-156` (relatório citou 155-165), `<ShareSignedDocumentsDialog>` renderizado dentro do dialog em `:225-231` (relatório: 226-232). Segundo dialog: `apps/web/src/features/encounters/patient-document-share.tsx:152-198` (`aria-modal="true"`, l.155), aberto via `useDialogFocus` (`:141`), que chama `dialog.showModal()` e restaura o foco anterior ao fechar (`apps/web/src/components/use-dialog-focus.ts:44-52` e cleanup). Guards: botão só com `candidates.length > 0` e desabilitado se `busy` (`print-preview-modal.tsx:147-152`); entrega só renderiza com `sharing && candidates.length > 0` (`:225`). | O fato está certo e o guia #3 é explícito ("assinatura de documento: nunca modal sobre o modal do documento", exceção "praticamente nenhuma"). Mas o impacto é menor que o alegado: são `<dialog>` nativos empilhados — Esc/cancel atinge só o do topo, o de baixo fica inerte, e o foco volta ao botão que abriu (`use-dialog-focus.ts:44-52`). A alegação "prévia talvez já não corresponda ao que entregou" não se sustenta: a entrega não muta documento nenhum — lista originais e oferece compartilhar/baixar o PDF assinado (`patient-document-share.tsx:87-126,178-186`); fechar devolve a prévia intacta (mesmos `candidates`, seleção preservada). É um desvio localizado, no fim do fluxo, reversível com um Esc, sem perda de dados nem ambiguidade de estado. Correção do relatório (entrega como estado do mesmo modal ou fechar a prévia antes) continua certa — como média, não alta. |
| C-02 | **CONFIRMADO COM RESSALVA** (alta mantida) | Cabeçalho com até 2 botões: `apps/web/src/features/patient-detail/encounter-workspace.tsx:592-633` ("Assistente Clínico" só se `canWrite && aiAllowed`, l.606; "Assinar e imprimir" sempre, l.621-631). Nav fixa de etapas: `:635-688` (relatório: 635-693), `sticky` (l.637), até 5 itens — Gravação e Revisar propostas só com `canWrite && aiAllowed` (l.639, 657), Revisar e concluir só com `canWrite` (l.669). Barra de gravação só com `canWrite && aiAllowed`: `:690-708`. Abas de documentos (3 base + adicionais): `:716-800`, base em `:292-296`. "Uso de IA": `:807-881`, mas é `<details>` **sem `open`** (l.808) — nasce recolhido, só a linha-resumo aparece, e só na aba Evolução (l.807). Badges de vinculados: `:998-1004`. Dock: 3 botões filtrados por `aiAllowed` (`:1022-1042`) + 5 tipos de conduta (`:1043-1069`, `conductTabs` em `:290`) — a fileira de condutas fica visível **mesmo com Transcrição/Propostas abertas** (está fora dos painéis `hidden` de `:1072,1086,1130`); só um painel do dock é visível por vez. Duplicação exata: nav "Revisar propostas" → `openTools("ai")` (l.661) = dock "Propostas IA" (l.1027); nav "Condutas" → `openTools("conduct")` (l.666) = dock "Condutas rápidas" (l.1028). Acima de tudo ainda há as 8 abas do prontuário (`apps/web/src/features/patient-detail/index.tsx:102-111,529-557`), que o relatório nem contou. | Ressalvas que enfraquecem a formulação, sem derrubar o achado: (1) o estado máximo (5 itens de nav, gravação, 3 botões de dock) só existe com escrita + IA permitida; sem IA a nav cai para 3 itens e o dock para 1 botão + condutas; somente leitura, menos ainda. (2) "Superfícies simultâneas" é exagerado para painéis: um dock por vez, uma aba de documento por vez, Uso de IA recolhido — o que é simultâneo é a **navegação** (abas do prontuário + nav de etapas + abas de documento + dock + tipos de conduta = 5 sistemas, não 3). (3) A nav sticky tem função real em viewport estreita, onde o dock cai para baixo do editor (grid de 2 colunas só em `xl`, l.709) — é atalho persistente, não só duplicação; em `xl`, porém, nav e dock coexistem lado a lado duplicando 2 destinos, o que o #5 veda ("dois caminhos para a mesma ação"). (4) Condutas dentro da consulta vs. abas Receitas/Exames/Atestados do prontuário não são o mesmo contexto: a conduta mantém a evolução visível ao lado; a aba troca a tela — duplicação de destino, não de função. Mesmo assim, alta se sustenta: é a tela principal de trabalho, usada em toda consulta, com duplicação literal nav↔dock e fileira de condutas sempre exposta; o #5 manda painel que não é da tarefa atual recolher/virar aba. Correção do relatório (um sistema só, CTA único) está certa; só não apagar a nav sem resolver o acesso em tela estreita. |
| C-17 | **REBAIXAR p/ média** (fato confirmado; alta inflada) | Query combina busca + mês: `apps/web/src/features/encounters/encounters-page.tsx:88-95` (`month` omitido só na lixeira, l.90-92; `status` idem, l.94). Campo diz só "Buscar atendimento..." (`:181-191`, placeholder l.185, `aria-label` l.182). Vazio genérico: `:317-319`. Servidor confirma o AND: filtro por mês em `packages/server-runtime/src/native-clinical/encounter-documents.ts:38-43` e busca por nome/título/motivo em `:57-59` — buscar não amplia o escopo. Atenuante: o mês exibido está visível na mesma barra de filtros, ao lado do campo (`encounters-page.tsx:193-221`, rótulo do mês l.207-209), e na lixeira a busca é global (sem mês). | O defeito é real e a correção é barata (busca global ou "Buscar neste mês" + limpar no vazio) — deve ser feita. Mas "potencial clínico" de concluir que o registro não existe é hipótese de leitura, não consequência demonstrada: o seletor de mês está na mesma linha do campo, com o mês por extenso; quem procura fora do mês vê um filtro ativo ao lado, e o erro é recuperável trocando o mês (sem ação destrutiva, sem emissão, sem decisão clínica tomada sobre o vazio). É violação de #4 (copy esconde escopo) de impacto localizado numa lista administrativa — média, no topo da média pela facilidade de correção, não alta ao lado da tela de consulta (C-02). Nota: o mesmo raciocínio vale para o filtro de status (l.94), que o relatório não citou. |
| C-03 | **CONFIRMADO COM RESSALVA** (média mantida) | Ordem antes do 1º campo de medicamento (`prescription-panel.tsx:675-690`): descrição da seção (`apps/web/src/features/patient-detail/prescription-panel.tsx:532-534`), aviso SNCR incondicional (`:545-547`; texto em `packages/contracts/src/clinical/prescription.ts:134-135`, ~55 palavras), biblioteca recolhida (`apps/web/src/features/patient-detail/rx-library.tsx:48-58`, `<details>` sem `open`, conteúdo só após abrir, l.58), chips frequentes + "Duplicar última" (`prescription-panel.tsx:594-637`). Chips são 4 medicamentos **fixos no código** (`:386-391`), sempre presentes com escrita; "Duplicar última" só se `prescriptions[0]` (l.609). Dock de 22-27rem: `encounter-workspace.tsx:709` (relatório citou l.712). Biblioteca aberta: 4 filtros (`rx-library.tsx:115-151`; relatório: 118-145) + sugestões/favoritos condicionais (`:152-189`, só sem filtro ativo) + seletor de protocolo (`:192-210`). | Fato confirmado, com três ressalvas: (1) a biblioteca nasce fechada — o custo padrão é uma linha de resumo, e os 4 filtros só aparecem para quem a abre de propósito; tratá-los como obstáculo ao formulário exagera. (2) Chips frequentes não são só ruído: preenchem o nome do medicamento na linha selecionada (l.595-608) — são atalho da própria tarefa, embora hardcoded (não são "frequentes" do médico). (3) O aviso SNCR tem cobertura parcial da exceção do #2 (consequência legal: receita controlada no Pluma não vale para dispensação) — o problema não é existir, é ser caixa longa, permanente e anterior a saber se o medicamento é controlado, inclusive em somente leitura (l.545 não tem guard de `canWrite`). Média se sustenta pelo atrito em toda prescrição no dock estreito; a correção certa é a do relatório (formulário primeiro, SNCR condicional/curto), sem remover os chips. |
| C-04 | **CONFIRMADO COM RESSALVA** (média mantida como padrão; instâncias isoladas são baixas) | Linha de `/encounters` sempre com badge, inclusive "Concluído": `encounters-page.tsx:354-356`. Badge de modalidade sempre, mesmo tom para os dois valores: `encounter-workspace.tsx:596-598`. Quatro badges de contagem incluindo zeros, incondicionais: `encounter-workspace.tsx:1000-1003`. Badge de contagem de sugestões só se houver sugestões e sem busca manual: `apps/web/src/features/patient-detail/encounter-ai-sidebar.tsx:445-447` (relatório citou l.446). Badge de cenário em cada protocolo sugerido: `encounter-ai-sidebar.tsx:498`. Badges dose/via/frequência/duração só dentro do detalhe de protocolo selecionado, com escrita: `rx-library.tsx:299,312-317`. Badge "Registro de emissão" repetido por documento: `apps/web/src/features/patient-detail/encounter-completion-review.tsx:95` (**l.95, não l.73** como citou o relatório), só se houver documentos (`:80`). | Todas as instâncias existem; as ressalvas são de enquadramento: (1) são 6 telas/contextos diferentes, não uma lista só — o critério do #6 (badge em >~20% das linhas, exceção não salta) se aplica de verdade a `/encounters` e aos protocolos; contagens slate abaixo do editor e badge único de sugestões são ruído menor. (2) "Em andamento" e "Telemedicina" podem ser a exceção legítima conforme a distribuição real — o defeito comprovável é badge para o estado normal ("Concluído", "Presencial") e mesmo tom para os dois valores, não a existência de marca no desvio. (3) Dose/via/frequência em pílulas é mais #1 (cor como código, já coberto por C-13) que #6. Como padrão transversal de "tudo ganha selo" a média se sustenta e a correção é remoção pura barata; isoladamente, cada instância fora de `/encounters` seria baixa. |

## Síntese para o consolidado

- **Altas que sobrevivem: 1 de 3 (C-02).** C-01 e C-17 devem descer para média — são defeitos reais e baratos de corrigir, mas localizados, reversíveis e sem consequência clínica demonstrada; mantê-los como alta dilui a prioridade da tela de consulta.
- **Nenhum achado refutado** e nenhuma evidência fabricada: todas as linhas citadas existem e dizem o afirmado, com deslizes de ±algumas linhas em 4 citações (C-01 botão, C-02 faixas, C-03 dock, C-04 l.73→95).
- **Padrão de inflação do relatório C:** severidade alta usada para "violação clara da regra" (C-01, #3 sem exceção) e para "risco hipotético de leitura" (C-17), em vez de impacto na tarefa. Se o mesmo critério foi usado nas outras áreas, vale rebaixar em lote os altos que forem localizados/reversíveis e reservar alta para o que é pervasivo na tarefa principal ou bloqueia/mislead com consequência.
- **Amostra de médios (C-03, C-04):** ambos sustentam média como padrão recorrente, mas com escopo menor que o texto sugere (biblioteca fechada, chips úteis, badges espalhados por telas). Sugere que os médios do relatório C estão, no geral, bem calibrados — o problema de calibração está no topo.


---

## Área D

# Revisão adversarial — Área D (altas D-01…D-07 + amostra D-08/D-09)

- Snapshot conferido: `repo/` em `bad2f74` (HEAD verificado). Somente leitura; nenhum código alterado.
- Régua: `guia-ui-unslop.md` #1–#10. Severidade julgada por impacto na tarefa (perda de trabalho, estado falso que induz decisão, bloqueio) × frequência/escopo — violação certa de regra visual não é automaticamente "alta" se não bloqueia, não perde dado e não afirma estado falso.
- Abreviações resolvidas: `LIB/` = `apps/web/src/features/library/`; `AP` = `apps/web/src/features/assistant/assistant-page.tsx`; `ACP` = `apps/web/src/features/assistant/assistant-chat-panel.tsx`; `PP` = `apps/web/src/features/pending/pending-page.tsx`; `NP` = `apps/web/src/features/pending/new-pending.tsx`. Caminhos abaixo relativos à raiz do repo.
- **Resultado: 1 CONFIRMADO, 2 CONFIRMADO COM RESSALVA, 4 REBAIXAR, 2 REFUTADO. Das 7 altas, só 2 se sustentam (D-02, D-04).**

| ID | Veredito | Evidência conferida | Justificativa |
|---|---|---|---|
| D-01 | **REBAIXAR p/ média** | Editor em modal: `LIB/templates-section.tsx:413` (`LibraryDialog`) e `:624-635` (`ClinicalEditor`); prévia somente leitura também em modal com `editable={false}` (`:289-293,315-325`). Botão "Macros (;)" **sem guarda de `editable`** (`components/clinical-editor.tsx:1300-1302`) abre `ClinicalMacrosDialog` (`:1329`), que faz `dialog.showModal()` (`components/use-dialog-focus.ts:48-50`; conteúdo em `components/clinical-editor-macros-dialog.tsx:24,104-110`). Mitigações conferidas: pilha nativa de `<dialog>` — Esc/`cancel` atinge só o diálogo do topo (`use-dialog-focus.ts:26-29`; `LIB/library-controls.tsx:90-93`), fundo fica inerte, foco é restaurado ao fechar (`use-dialog-focus.ts:98-106`), e o estado do editor subjacente não se perde. | Violação de #3 é real e sem exceção no guia, inclusive na prévia somente leitura (onde editar macros nem faz sentido). Mas o dano alegado ("Esc ambíguo") não se sustenta: o comportamento é determinístico (fecha só Macros, volta ao editor intacto). É fluxo secundário sob demanda, sem perda de dado nem bloqueio da tarefa. Alta inflada; média é o teto. A correção sugerida (painel inline/estado do mesmo modal; ocultar na prévia) continua válida. |
| D-02 | **CONFIRMADO (alta)** | `LibraryDialog` fecha direto: `onCancel` só bloqueia se `busy` (`LIB/library-controls.tsx:90-93`) e "Fechar" idem (`:99-101`); nenhum `dirty`/`beforeunload`/confirmação de descarte em `LIB/*.tsx` (busca textual vazia). Editores são estado local puro: modelo (`LIB/templates-section.tsx:352-364` — título/categoria/rascunho rich/seções; salvar em `:452-463`), conhecimento (`LIB/knowledge-section.tsx:155-164,217-221`; OCR importa até 500 mil caracteres, `:199-202,317-325`, e o texto revisado se perde igual). Sem autosave/rascunho persistido na biblioteca. Atenuante parcial: clique no backdrop **não** fecha (sem handler em `library-controls.tsx:85-105`) — só Esc e "Fechar". | Perda irreversível de trabalho longo (modelo clínico inteiro; OCR de até 10 páginas revisado à mão) por um Esc acidental, sem rede. É o pior caso da área e o único com perda de dado. Alta sustentada; correção como estado do mesmo modal está alinhada ao #3. Ressalva menor de escopo: prompts/memórias/timbrados são formulários curtos — a alta vem de Modelos e Conhecimento, não de "todos" igualmente. |
| D-03 | **REFUTADO** | A linha existe: `AP:43-44` (`if (!data?.user) return null;`), mensagem de sem-permissão em `AP:45-50`, e ambas as rotas usam o gate (`AP:54-60,161-167`; rotas em `apps/web/src/router.tsx:196-207`). **Mas o pai já resolve a sessão antes de montar a rota:** `SessionLayout` (`apps/web/src/components/app-shell.tsx:72-112`) mostra "Carregando sessão..." nomeado enquanto carrega (`:79-90`), redireciona a `/login` se não autenticado em rota não pública (`:92-94`) e repete o estado de carregamento se `data` é indefinido (`:100-112`); só então renderiza o shell com o `Outlet` (`:118-135`), sob `VaultAccessGate` (`:758-767`, ligado à raiz em `router.tsx:133-151`). A query é a mesma chave/cache (`queryKeys.session`) nos dois lugares. Não há outro mount de `AssistantPage`/`AssistantHistoryPage` fora do router. | No app roteado, carregando ≠ branco (há estado nomeado), sessão expirada/erro sem cache ≠ branco (vai a `/login`), e erro de refetch com cache mantém `data.user`. O `return null` é defesa morta/inalcançável no fluxo real, não tela em branco indistinguível. Como achado de UI é refutado; resta no máximo higiene de código (baixa). Observação: erro de sessão virar redirect a login pode merecer discussão própria, mas não é o que o achado afirma. |
| D-04 | **CONFIRMADO COM RESSALVA (alta mantida)** | Notice sempre que `!permission` (`ACP:570-575`) + `fieldset disabled` (`ACP:576-578`). `permission` nasce `false` até a consulta resolver: `lib/use-consultation-ai-choice.ts:23-35` exige `isSuccess && isFetchedAfterMount` (com `refetchOnMount: "always"`, `:16` — nem cache conta) e devolve `false` fora disso. Origem do vínculo: `ACP:206-213`. Escopo real, mais preciso que o relatório: (a) conversa nova **avulsa** não pisca — `linkedId = null` ⇒ `permission` verdadeiro (`ACP:210`; `use-consultation-ai-choice.ts:34`); (b) conversa nova vinculada e **qualquer thread existente** (inclusive avulsa, pois `linkedId` é `undefined` até `details` resolver, `ACP:206-210`) piscam o falso "sem autorização" a frio. Refetch periódico/foco não repisca (dado preservado, `isFetchedAfterMount` permanece). | Estado falso sobre autorização/consentimento de IA, exibido a cada abertura vinculada/existente, com composer desabilitado e salto de layout quando some — é exatamente o "estado errado" que o #10 trata como risco clínico, não só visual. Alta sustentada, com a correção de escopo acima (o relatório erra ao dizer "toda abertura" sem distinguir avulsa nova, e subestima ao não notar a thread avulsa existente). Correção proposta (estado "verificando…") é a certa; fail-closed no envio pode continuar, só a **afirmação** não pode preceder a verificação. |
| D-05 | **REBAIXAR p/ média** | `priorityTone` em `PP:26`; badge incondicional em toda linha (`PP:201-203`); default "medium" na criação (`NP:27`) e também no contrato (`packages/contracts/src/clinical/workspace-ops.ts:125`). Badge é pequeno e textual: 11px, rótulo "Baixa/Média/Alta" (`NP:14`), tons slate/âmbar/vermelho sobre superfícies suaves (`apps/web/src/components/ui/primitives.tsx:191-214`). | Violação de #6 real (100% das linhas com selo; Média — o default — vestida de aviso âmbar; "maioria âmbar" é inferência do default, não dado). Mas prioridade é informação de triagem que muda a ordem de ação, o rótulo é literal, as cores são intuitivas e Alta continua distinguível em vermelho. Nada bloqueia, nada afirma estado falso, nenhum dado se perde: é ruído de varredura, comparável ao D-10 (média no próprio relatório, com mais cores e verde enganoso). Alta inflada; média. A correção (selo só p/ Alta; idealmente junto ao D-21, prazo vencido) segue boa. |
| D-06 | **REBAIXAR p/ média** | Pílulas em todo card: categorias `bg-sage-50` e finalidades `bg-periwinkle-50`, sem condição (`apps/web/src/features/medcalc/medcalc-hub-page.tsx:269-286`); nome e descrição acima (`:254-268`), filtros de categoria/finalidade em `:151-184`, "Sugestão" fuzzy em texto (`:257-259`). Atenuantes: as duas cores têm significado consistente (tipo do metadado: categoria × finalidade), o texto está sempre presente (cor não é o único canal) e categoria/finalidade ajudam a desambiguar nomes parecidos ao navegar o catálogo — não são puramente decorativas no sentido do #1. | É o caso clássico de #6/#1 (selo no estado normal de 100% dos itens, duas cores sem legenda competindo com o nome) e a remoção enxuga o hub. Mas impacto é só visual/varredura: nenhuma tarefa bloqueada, nenhum estado falso, nenhuma decisão errada induzida. Na escala do próprio relatório, D-10 (mais cores, dose verde) é média e D-51 (cor decorativa nas bespoke) é baixa — D-06 como alta é inconsistente. Média pelo alcance (tela principal, todo card, várias pílulas por card). |
| D-07 | **REBAIXAR p/ média** | Mecanismo existe: fuzzy é import dinâmico (`packages/medcalc-ui/src/registry/catalog.ts:179-194`), hub só carrega sob demanda (`medcalc-hub-page.tsx:47-50`), resultados com `allowsFuzzy: fuzzyReady` (`:62-69`) e vazio imediato (`:224-231`, mais "0 resultados" em `:207-209`); sem fuzzy/sem match exato retorna `[]` (`catalog.ts:259-260`). Escopo real, bem menor que o alegado: só na **primeira** consulta da sessão com todos os termos ≥5 caracteres (`catalog.ts:174-177`), **sem** match exato ranqueado (`catalog.ts:247-258` — busca exata é síncrona e cobre o caso comum), até o chunk local do Fuse chegar; depois `loadedFuse` persiste (`catalog.ts:165,170-172`). No modal, o fuzzy **pré-carrega ao abrir** (`packages/medcalc-ui/src/components/CalculatorQuickSearch.tsx:55-59`), antes de digitar, e o "vazio" dele é só o botão "Limpar busca", sem texto de inexistência (`:276-287`) — o "idem modal" do relatório exagera. Agravante raro: se o import falhar, o erro é engolido (`medcalc-hub-page.tsx:49`) e o vazio para typos persiste. | Flash de vazio proibido pelo #10 existe, mas é transitório, autocorretivo, restrito a typo sem match exato na primeira vez — concluir "a ferramenta não existe" exige ler o flash e desistir antes de um chunk local carregar. Diferente do D-04 (toda abertura, afirmação sobre consentimento, composer travado). Comparável ao D-28 (flash de vazio, média no relatório). Média; correção ("Buscando…" enquanto `wantsFuzzy && !fuzzyReady`, nunca o vazio) continua correta e barata. |
| D-08 | **CONFIRMADO COM RESSALVA (média mantida)** | Protocolos usa `ListSkeleton rows={6}` (`LIB/rx-protocols-section.tsx:181-184`); as demais listas e a visão geral usam `LoadingNotice` (`LIB/templates-section.tsx:175`, `LIB/prompts-section.tsx:110`, `LIB/memories-section.tsx:46`, `LIB/letterheads-section.tsx:76`, `LIB/knowledge-section.tsx:106`, `LIB/library-hub-page.tsx:186,197`). Filtrar desmonta a lista: nova `queryKey` por filtro sem `placeholderData` (`templates:93-101`, `prompts:63-67`; default global sem placeholder em `apps/web/src/main.tsx:12-19`), então `isPending` com `data` indefinido apaga os cards (`templates:175-177`, `prompts:110-112`). Ressalvas: `useDeferredValue` (`templates:84`, `prompts:62`) evita um fetch por tecla; voltar a um filtro já visto é cache (staleTime 20s); e dois formatos de espera (lista × cards) são legítimos em princípio pelo #10 — o problema não é haver dois, é `LoadingNotice` não imitar formato nenhum e a lista sumir ao filtrar. | Núcleo confirmado: filtrar em Modelos/Prompts apaga o conteúdo e mostra "carregando", com salto ao voltar — violação de #10/#7 na tarefa central da tela. Média correta (transitório, sem perda nem estado falso; vazio só após resposta, `templates:176`). Correção (manter dados anteriores no refetch + skeleton de cards) é a certa. |
| D-09 | **REFUTADO** (resíduo real já coberto pelo D-08) | A premissa é a mesma do D-03 e cai pelo mesmo guarda: `canWrite=false` enquanto a sessão carrega (`LIB/library-controls.tsx:20-23`) pressupõe montar a biblioteca sem sessão resolvida, mas `SessionLayout` só monta o shell/`Outlet` após sessão autenticada, com "Carregando sessão..." antes (`apps/web/src/components/app-shell.tsx:79-112,118-135`), mesma chave de cache `queryKeys.session`. Logo "Criar"/"Novo modelo" (`LIB/library-hub-page.tsx:133-159`; `LIB/templates-section.tsx:112`) já nascem com o valor final — não surgem empurrando o cabeçalho. O resíduo verdadeiro é outro: na visão geral, o `LoadingNotice` do sumário (`library-hub-page.tsx:196-198`) some e a contagem aparece dentro dos cards (`:236-243`, `min-h-32` em `:222` absorve parte), deslocando a grade — mas isso é carregamento do sumário, não permissão. | Como formulado (permissão piscando), refutado: o guarda pai torna o estado inalcançável no app roteado. O deslocamento da visão geral existe, porém é instância do D-08 (espera sem espaço reservado), não um achado de permissão separado. Se quiser manter registro, rebaixar o resíduo a baixa e fundir no D-08; a recomendação "distinguir carregando de sem-permissão" não se aplica aqui. |

## Padrão que a revisão expõe

1. **Guarda pai ignorado (D-03, D-09):** dois achados tratam "sessão carregando" como estado visível dentro da rota, sem considerar `SessionLayout`/`VaultAccessGate` (`app-shell.tsx:72-135,758-767`), que resolvem sessão antes de montar qualquer rota clínica e compartilham o cache `queryKeys.session`. Vale reexaminar, pelo mesmo motivo, qualquer outro achado da auditoria cuja premissa seja sessão/permissão "pipocando" após loading dentro de rota clínica — p.ex. a linha de estados de `/pending` ("sem escrita somem ações… e 'pipocam' após loading", `PP:37` usa a mesma query de sessão) e o transversal da biblioteca ("sessão pendente ⇒ `canWrite=false`").
2. **Alta usada para violação de regra, não para impacto (D-01, D-05, D-06, D-07):** os quatro são violações reais de #3/#6/#1/#10, mas sem perda, bloqueio ou estado falso persistente. Na escala interna do próprio relatório (D-10 média, D-28 média, D-51 baixa), todos são média. As altas que sobrevivem têm dano concreto: perda de trabalho (D-02) e afirmação falsa sobre autorização com composer travado (D-04).
3. **Escopo superestimado nos flashes (D-04, D-07):** ambos existem, mas com condições mais estreitas (e, no D-04, também uma mais larga: thread avulsa existente) do que o texto afirma. Registrar a condição exata importa para a correção não virar skeleton onde não há espera.


---

## Área E

# Revisão adversarial H — área E (altos E-01..E-12 + amostra E-13/E-14)

Snapshot conferido: `bad2f74`. Somente leitura do código; caminhos relativos a
`apps/web/src/`. Método: para cada achado, abrir a evidência citada e procurar
guard a montante, cache compartilhado, estado alternativo e inflação de
severidade pela régua do guia (impacto na tarefa, não só violação formal).

**Contagem (12 altos):** 0 confirmados puros · 3 confirmados com ressalva
(mantêm alta: E-04, E-05, E-07) · 8 rebaixados (E-02, E-06, E-08, E-09, E-12
para média; E-03, E-10, E-11 para baixa) · 1 refutado (E-01).
**Amostra de médios:** E-13 rebaixado para baixa; E-14 confirmado (média).

O padrão: o relatório E leu os painéis isolados e perdeu os guards a montante
(`VaultAccessGate` + `SessionLayout`, que já garantem sessão e status do cofre
antes de qualquer filho montar) — isso derruba E-01, o núcleo de E-03 e metade
de E-02. E vários "altos" são violações formais do guia sem impacto de tarefa
proporcional (badge, contadores, linha clicável em ambiente de validação,
densidade de configurações), inflados por agregação ou por dupla contagem da
mesma rolagem (E-08+E-09).

| ID | Veredito | Evidência conferida | Justificativa |
|---|---|---|---|
| E-01 | **REFUTADO** | `features/settings/settings-page.tsx:211,215-223,322` diz o afirmado isoladamente, mas `components/app-shell.tsx:758-766` envolve tudo em `VaultAccessGate`; `components/vault-access-gate.tsx:200-206,283-293` só renderiza `children` com sessão e status `unlocked` já buscados (`isFetchedAfterMount`), e `components/app-shell.tsx:79-94` mostra "Carregando sessão..." / redireciona antes disso. Mesma `queryKeys.session` nos dois lugares. | O admin em deep-link nunca vê "Seção restrita" com sessão pendente: a tela de configurações nem monta antes da sessão resolver, e quando monta o cache já tem o usuário. Se a sessão cair depois, o gate troca para "Verificando acesso", não para o aviso restrito. Flash inexistente; correção proposta é desnecessária. |
| E-02 | **REBAIXAR p/ média** | Metade verdadeira: `features/settings/settings-page.tsx:240-245,399-407` — sem `settings.data`, sempre "Carregando cabeçalho de documentos...", sem ramo de erro/retry (retry global é 1, `main.tsx:14-17`; cache de `print-page.tsx:291` pode mascarar). Metade falsa: linha 378 usa `vaultStatusKey(access)`, a mesma query que o gate exige com sucesso antes de montar filhos (`vault-access-gate.tsx:72-93,251-259`) e cujo erro substitui a tela inteira por "Conexão protegida interrompida" (`vault-access-gate.tsx:232-249`). | O painel delta não "surge empurrando" nem "some em silêncio": ao montar `data`, `vault.data` já existe; se errar, a tela toda sai, não só o painel. Resta o loading infinito de `documents` em erro frio — estado errado permanente, mas em formulário admin de cabeçalho, sem risco clínico e com saída por recarregar. Média, não alta. |
| E-03 | **REBAIXAR p/ baixa** (núcleo refutado) | Defaults falsos existem no componente (`features/settings/vault-security-panel.tsx:40-41,114-115,155-160,226,257`), mas a query é a mesma do gate (`vault-security-panel.tsx:34-38` × `vault-access-gate.tsx:72-82`, mesma `vaultStatusKey`), que só libera filhos com status `unlocked` buscado (`vault-access-gate.tsx:84-93,283-293`) e desmonta tudo se o status errar (`vault-access-gate.tsx:232-249`). Resíduo real: erro de `inactivityMutation` sem exibição (só sucesso em `vault-security-panel.tsx:237-241`); `lockVaultMutation` limpa a sessão já no `onMutate` (`vault-security-panel.tsx:100-112`), ou seja, há feedback (logout), só não há mensagem se o trancamento falhar no servidor. | Não há flash de defaults nem painel em erro: o dado chega antes da montagem pelo cache compartilhado. Sobram dois furos menores de feedback de mutação. Baixa. |
| E-04 | **CONFIRMADO COM RESSALVA** (alta mantida) | `features/native-backup-panel.tsx:22-32` (policy/jobs sem gate), `:122-123` (`managed=false`, `history=[]` por padrão), `:154-172` (botão desabilitado + "Configure o histórico clínico abaixo para começar." + "Nenhuma versão clínica publicada."), `:195-203,225-372` (criar cópia, descartar prévias e restaurar montados e acionáveis durante a espera), lista de recuperação sem vazio (`:210-223`). Nenhum outro lugar pré-busca `backupPolicy`/`jobs`. | Ressalvas: "rotinas" não piscam — o formulário só monta com `policy.data` (`native-backup-panel.tsx:373-379`), então em managed ele nunca aparece, não "desaparece"; e em revisita dentro do cache (stale 20s, `main.tsx:15`) o flash não ocorre. Mesmo assim, no primeiro acesso o estado falso é acionável (criar/descartar/restaurar) e afirma ausência de backup — em tela de recuperação, isso sustenta alta. |
| E-05 | **CONFIRMADO COM RESSALVA** (alta mantida) | Contagens exatas: 21 `<Field` e 17 `type="checkbox"` em `features/native-backup-panel.tsx`; 4 painéis (`:144,175,226,626`), 2 fieldsets de rotina (`:644,871`), delta com 2 painéis (`features/settings/vault-delta-panel.tsx:295,579`), padrão `<details>` existe (`features/settings/local-resources-section.tsx:168,375`). | Ressalvas: parte é condicional — RFC 3161/PEM/OID só com `local` e frequência ≠ off (`native-backup-panel.tsx:704,732`), fuso só com horário diário (`:811-829`), retenção só se ativada (`:975`), "Dados locais" só no Electron (`features/settings/general-settings-section.tsx:268-271`). Ainda assim é a seção mais densa, mistura tarefa frequente (criar/restaurar) com configuração rara sem recolhimento, e a correção é barata. Alta mantida, mas o "~30 controles" é teto, não o estado típico. |
| E-06 | **REBAIXAR p/ média** | Citações conferem literalmente: `features/settings/vault-security-panel.tsx:134,249-251,355`; `features/native-backup-panel.tsx:341,706,743,752,821`; `features/settings/vault-delta-panel.tsx:474`; `features/settings/ai-settings-section.tsx:257,277`; `features/settings/telemetry-settings-section.tsx:96-97`; `features/settings/integrations-section.tsx:21-26` (sem intro); `features/settings/api-keys-panel.tsx:213-225`. | Inflação por agregação e contexto ignorado: vários termos são precisão necessária para quem configura (RFC 3161/PEM/OID só aparecem após optar pelo carimbo, `native-backup-panel.tsx:732`; "127.0.0.1/::1" vem depois da explicação em linguagem comum; "Re-encapsula a mesma VMK" vem com o efeito "sem reescrever os prontuários"); os escopos têm rótulos em português claro (`api-keys-panel.tsx:22-35`), contra o "sem definir" do relatório; PostHog/OTLP são nomes de destino em linha de status. Sobram casos reais e pontuais — "Cloud ZDR" sem expandir (decisão de privacidade!), "fatos e projeções", VMK/vault.meta.json no subtítulo, Integrações sem uma frase. Conjunto é média; "Cloud ZDR" isolado mereceria correção prioritária. |
| E-07 | **CONFIRMADO COM RESSALVA** (alta mantida) | Lista só com UUID cru: `features/settings/vault-delta-panel.tsx:601-618` (608); resolvedor repete UUID (`:703`), alternativas "Alternativa N (vN)" (`:758`) sem origem; campo UUID sempre visível (`:627-645`). Contrato não traz dispositivo nem título humano: `packages/contracts/src/vault-delta.ts:68-79,87-93` (só `streamId`, `actorId`, datas, valor). | Ressalva importante: a decisão não é cega — o resolvedor mostra versão base, datas e o conteúdo de cada alternativa com rótulos humanos (`vault-delta-panel.tsx:38-56,722-768`), com motivo obrigatório e confirmação RESOLVER (`:771-806`). O que falta é triagem (qual registro é cada conflito na lista, quando há vários) e procedência (qual computador/autor — `actorId` existe no contrato e nem é exibido). Escolher versão clínica sem identificar o registro na lista sustenta alta. |
| E-08 | **REBAIXAR p/ média** | Ordem confere: `features/settings/general-settings-section.tsx:167-251` (Aparência, Editor, Sessão ativa, `SecuritySection` = perfil/PIN/senha em `features/settings/security-section.tsx:4-13`, Assinatura, Google Agenda, Documentação). São 9 blocos, não 8. | Configuração em rolagem única com painéis nomeados é convenção de apps reais (#9 a favor do código, não contra); os painéis são compactos (`text-xs`) e o perfil é o 4º bloco, não está "enterrado" atrás de diagnóstico — assinatura/Google vêm depois dele. Densidade real, mas sem tarefa bloqueada. Média. (E-26, a duplicação da "Sessão ativa", é o corte mais barato aqui.) |
| E-09 | **REBAIXAR p/ média** | Catálogo confere: 8 métodos com detalhe sempre abertos (`features/settings/signing-diagnostics-panel.tsx:104-185`), instruções (`:149-168`), e no pai dois parágrafos + dois links (`features/settings/general-settings-section.tsx:205-237`); painel só para `clinical:write` (`general-settings-section.tsx:208`). | É uma tela de diagnóstico/configuração de assinatura: quem chega aqui quer justamente saber quais métodos existem e o que falta para cada um — esconder os "não configurado" esconde o caminho de ativação. O excesso real é a duplicação de instruções pai×painel e os 8 cartões sem hierarquia (pronto vs. opcional). Média; e note-se a dupla contagem com E-08 — é a mesma rolagem cobrada duas vezes como "alta". |
| E-10 | **REBAIXAR p/ baixa** | Fato confere: badge em toda linha (`features/audit-page.tsx:235-239`), leituras ocultas por padrão (`:90,102-104`), logo quase tudo visível é "Alteração" azul. | Violação formal de #6 sem impacto proporcional: selo pequeno, tela forense de administrador, e a classificação leitura×alteração é informação real quando as leituras são exibidas (aí o selo distingue). Remover o selo do estado normal é correção de minutos; chamar de alta ao lado de E-04/E-07 distorce a fila. Baixa. |
| E-11 | **REBAIXAR p/ baixa** | Contadores sempre visíveis: `features/mobile-capture/mobile-capture-page.tsx:209-222` ("Quadros em fila", "Quadros confirmados"), ao lado de duração, com pill de conexão (`:202-207`) e aviso/erro próprios (`:273-278`). | "Quadros em fila" não é telemetria inútil: fila crescendo é o sinal de que o áudio ainda não foi confirmado — decisão real de esperar/não encerrar e checar a conexão, antes de existir um limiar de "aviso" definido. O redundante é "confirmados" e o jargão "quadros". Dois números em `text-sm` não competem com o botão principal (`:224-242`). Baixa: renomear/recolher confirmados, manter fila ou virar exceção com limiar explícito. |
| E-12 | **REBAIXAR p/ média** | Fato confere: só o nome é link sublinhado, CPF em texto morto, sem hover de linha (`features/native-vault/patients.tsx:117-131`). | Violação clara de #8, mas o contexto rebaixa: é o cofre nativo, declarado na própria tela como "Ambiente de validação com dados sintéticos" (`patients.tsx:57-59`), não a lista principal de pacientes. Alvo de toque pequeno continua errado e a correção é trivial. Média. |
| E-13 (médio) | **REBAIXAR p/ baixa** | Cadastro sempre aberto e antes na ordem visual desktop: `features/native-vault/patients.tsx:61-92` (`lg:grid-cols-2`, cadastro `lg:order-1`, busca `order-first lg:order-2` em `:92`); formulário com 8 campos (`components/patient-form.tsx:35-110`); só com `patients:write` (`patients.tsx:62`). | Em desktop os dois painéis ficam lado a lado: a busca não é empurrada para baixo da dobra nem exige rolagem — a "competição" é só ordem de leitura (cadastro à esquerda). No mobile a busca já vem primeiro. Num ambiente de validação onde cadastrar e localizar são as duas tarefas, o custo é visual, não de tarefa. Baixa. |
| E-14 (médio) | **CONFIRMADO** (média mantida) | Sem loading do status: badge e caixa de dispositivos só com `status` (`features/settings/vault-delta-panel.tsx:304-356`), mas "Nenhum conflito pendente de revisão neste cofre." renderiza já na espera (`:621-625`, pois `conflictIds` nasce vazio em `:263-269`); "Exportar" habilitado sem status (`:381-384`). No erro, o texto de vazio persiste e o erro aparece no painel anterior (`:284-291,572-576`). O gate de montagem (`settings-page.tsx:378`) é do status do cofre, não do delta — não protege aqui. | Falso negativo transitório em revisão de conflito clínico, exatamente o flash que #10 proíbe; exportar habilitado é inofensivo (servidor valida). Média correta — e, pelo risco de "nenhum conflito" falso, é mais grave que vários "altos" rebaixados acima. |

## Pontos mais importantes

1. **E-01 refutado e E-03/E-02 (metade) derrubados pelo mesmo guard**: o
   relatório não considerou `VaultAccessGate`/`SessionLayout`. Qualquer
   correção derivada desses três achados deve ser cancelada ou reduzida ao
   resíduo (loading infinito de `documents`; erro de inatividade sem exibição).
2. **Altos que sobrevivem**: E-04 (estado falso acionável em backup), E-05
   (densidade de `data`) e E-07 (conflito sem identificação na lista). São os
   três que merecem fila prioritária.
3. **Inflação sistemática de severidade**: badge (E-10), contadores (E-11) e
   linha clicável em ambiente de validação (E-12) como "alta" colocam enfeite
   no mesmo nível de estado errado em backup/conflito. E-08+E-09 cobram a
   mesma rolagem duas vezes; E-06 agrega ~12 exemplos heterogêneos num único
   alto, vários deles precisão legítima de administração.
4. **E-14 (médio) é mais grave que metade dos altos**: "nenhum conflito"
   falso durante a espera deveria subir na fila, não ficar atrás de E-10/E-11.


---

## Área F

# H-F — Revisão adversarial dos achados altos do relatório F (Android)

- **Snapshot conferido:** `~/workspace/pluma-ui-auditoria/repo` (dev `bad2f74`, conforme relatório F). Somente leitura; nenhum código alterado.
- **Escopo:** os 20 achados de severidade alta do F (F1: F-01, F-02, F-03, F-04, F-09 · F2: F-16…F-23 · F3: F-48…F-54) + amostra dos 2 primeiros médios (F-05, F-06). Total revisado: **22**.
- **Método:** cada evidência citada foi aberta no arquivo:linha, com contexto, guards/condições de renderização e primitivas relacionadas; severidade reavaliada pela régua do guia (`guia-ui-unslop.md`) e pelo impacto na tarefa (alta = viola regra estrutural de forma sistêmica, bloqueia/atrapalha a tarefa clínica principal ou cria risco de leitura clínica errada; ruído recorrente sem bloqueio = média; polimento localizado = baixa).
- **Caminhos:** relativos a `apps/android/src/`, salvo indicação contrária. Todas as linhas abaixo foram conferidas neste snapshot.
- **Resultado:** **2 CONFIRMADO · 11 CONFIRMADO COM RESSALVA · 9 REBAIXAR (8 p/ média, 1 p/ baixa) · 0 REFUTADO.** Nenhum achado é falso no fato central; o problema do F é severidade inflada e contagem duplicada entre frentes (ver §Duplicações). Dos 20 "altos", 12 ids mantêm alta, que correspondem a **9 problemas únicos**.

| ID | Veredito | Evidência conferida | Justificativa |
|---|---|---|---|
| F-01 | CONFIRMADO COM RESSALVA | `ui.tsx:423` SelectField renderiza `<Dialog>`; `ui.tsx:319` Dialog é `<Modal transparent>`; dentro de diálogo em `screens/operations.tsx:171`+`:174` e `screens/daybook.tsx:1138` (AppointmentForm) com selects em `:590`/`:596`. **Erro de citação:** `directory.tsx:260` é "Ordenar pacientes", fora do diálogo (diálogo fecha em `:246`); o caso real é `directory.tsx:107` ("Sexo cadastrado", dentro de `PatientDemographics`) renderizado no diálogo de `:234`. | Violação #3 literal e sistêmica (69 usos de SelectField no cliente). Ressalvas: estado do formulário é preservado (o modal de baixo continua montado) e o voltar fecha a camada de cima (`onRequestClose` em `ui.tsx:322`), então o dano é desorientação, não perda de dados. Alta se sustenta como defeito de primitiva. |
| F-02 | CONFIRMADO COM RESSALVA | `clinical-alert.tsx:54-56` confirmação é `<Dialog>` na raiz, sobre `{children}`; `screens/controls.tsx:95` `showAlert(label, confirm, …)`. Casos reais sobre diálogo: conflito de agenda dentro do AppointmentForm (`screens/daybook.tsx:520`, formulário no diálogo `:1138`), biblioteca (`screens/library.tsx:328` dentro do editor `:304`), bloco da evolução (F-18), "Trancar cofre" sobre o drawer (`workspace.tsx:887`, drawer é modal em `:711`). | O mecanismo permite empilhar e há casos reais, mas a frequência é exagerada: dos 28 usos de `confirm=` em `screens/`, a maioria é em página (modal único, sem empilhamento). "Terceiro estado visual" só ocorre se já houver diálogo aberto. Título da confirmação é o próprio `label` da ação (`controls.tsx:95`), então o contexto não some por completo. Alta como risco estrutural da primitiva; não como ocorrência ubíqua. |
| F-03 | REBAIXAR p/ média | `screens/controls.tsx:30-35` Load pendente = ícone + "Carregando…"; `grep -ri skeleton` = 0; 44 usos de `<Load`. Mas: erro e vazio são estados distintos (`controls.tsx:37-50`), sem flash de vazio; `workspace.tsx:1084` `gcTime: 0, refetchOnMount: "always"` torna o spinner frequente a cada remontagem. | Viola #10/#7 no formato, mas não bloqueia tarefa nem induz leitura errada: o spinner comunica espera e o conteúdo que chega empurra para baixo, sem alvo clicável pré-existente fugindo. O guia põe #7/#10 por último na ordem de aplicação. Média sistêmica, não alta. O que é alto neste tema é a ausência de estado (F-21), não a ausência de skeleton. |
| F-04 | REBAIXAR p/ média | `screens/daybook.tsx:193-195` badges Próximo/Atrasado condicionais + status incondicional; `:860-863` Telemedicina/status/conflito; tons em `:76-82` ("Agendado" azul, "Concluído" verde etc.). "Próximo" duplica seção (`:256`) e fundo tintado (`:171-176`). | Fato correto, inclusive 3 badges possíveis (próximo pode ser atrasado: `next` é o primeiro scheduled/in_progress, `:145-147`). Mas status da agenda é informação que muda a ação (atender/retomar/falta) e a fila mistura status; não é selo puramente decorativo como o "sem registro" do F-16. Ruído recorrente = média. Remover só "Próximo" e rebaixar "Agendado" a texto resolve a maior parte. |
| F-09 | CONFIRMADO COM RESSALVA | `ui.tsx:1753` chip `minHeight: 32` sem hitSlop (`FilterChip` em `:1386-1408`); `:1737` segmented 36; `:1712` tab 38; `:1614` searchClear `padding: 4` + ícone 15 (`:903`) ≈ 23dp sem hitSlop. Contraexemplos no próprio relatório: `selectInput` é 40 (`:1461`), ou seja, atende o "~40dp" do guia; botão `+` de 34 (`workspace.tsx:663`) tem hitSlop compensatório p/ 44 (`ui.tsx:732`). | Chip de 32dp e limpar-busca de ~23dp são violações reais de #8 nas primitivas mais tocadas; segmented/tab ficam 2–4dp abaixo do "~40" (margem, não abismo). Alta se sustenta pelo chip + searchClear e pela sistemicidade, não por todos os itens listados. |
| F-16 | CONFIRMADO | `screens/patients/chart.tsx:606-638` mapeia sempre as 4 categorias p/ `<Badge tone>` (red/amber/blue/green), com `emptyText="sem registro"` (`:629`); somam-se idade em badge azul (`:543`) e "Em atendimento" (`:546-550`) — até 6 selos. Guard: só renderiza após `safety` resolver (`:594-602`); erro vira banner bloqueante correto. | É o caso mais forte do F: "Alergias: sem registro" em vermelho e "Alertas: sem registro" em âmbar gastam as cores de exceção no estado normal, em todo paciente, competindo com alergia real. Ressalva de correção (não do achado): o negativo explícito tem valor clínico (distingue "sem alergia" de "não perguntado") — a correção deve manter o texto e tirar o selo/cor, não apagar a informação. Alta mantida. |
| F-17 | CONFIRMADO COM RESSALVA | `ui.tsx:422-423` + usos dentro de Dialog: `screens/patients/documents.tsx:100`+`:127`, `exports.tsx:66`+`:73`, `shared-note.tsx:670-671`, `:397` com selects em `:425/:491/:505`, segurança via `chart.tsx:668-675` + `overview.tsx:415`. | Fato integralmente correto, mas é **o mesmo defeito de primitiva do F-01** contado de novo com outros exemplos. Alta do problema: sim. Alta independente adicional: não — corrigir SelectField resolve F-01+F-17+F-48 de uma vez. |
| F-18 | REBAIXAR p/ média | `screens/patients/shared-note.tsx:388-396` `confirm()` chama `showAlert` com botão "Confirmar" destrutivo, de dentro do `<Dialog>` de `:397`; texto admite desfazer e há Desfazer na barra (botão "Desfazer", `shared-note.tsx:620`). | Viola #3 (modal sobre modal p/ ação reversível; guia manda executar+desfazer). Mas: é **segunda** camada, não "terceiro diálogo" como afirma o título; o título do alerta repete a ação ("Remover este bloco?", `:551`) mitigando o "Confirmar" genérico; e é um fluxo localizado, não estrutural em toda a frente (critério de alta do próprio F2). Média. Também é subcaso do mecanismo do F-02. |
| F-19 | CONFIRMADO COM RESSALVA | `screens/patients/consultation.tsx:173` Section Gravação, `:199` Atendimento em andamento com `:200` Uso de IA aninhada, 5 campos, 4 selects de revisão, ações em `:312-360`, `SharedNote` em `:377`. Guards: Gravação só com `canWrite && aiAllowed` (`:172`); "Revisar versão atual" só com conflito (`needsReview`); descartar rascunho só se `revision !== null`. | Densidade na tela da tarefa principal é real e alta. Ressalvas: "cinco painéis" conta painel condicional; Uso de IA é consentimento com consequência legal (exceção do guia, não poda pura) e os campos estruturados vs. evolução compartilhada têm papéis distintos no modelo de dados (`manual={!aiAllowed}` em `:377`) — o problema é hierarquia visual, não duplicação de editor. Alta mantida com correção mais cirúrgica que a sugerida. |
| F-20 | CONFIRMADO COM RESSALVA | `screens/patients/overview.tsx:502-522` OverviewPanel = SummaryEditor (5 campos multilinha sempre editáveis, `:88-97`) + VitalsPanel (`:517`) + SafetyPanel (`:518`) + LabsPanel (`:519`); LabsPanel repetido na aba Exames (`chart.tsx:742`). Formulário de vitais sempre aberto p/ quem escreve (`overview.tsx:234` em diante). | "Resumo" que é pilha de 4 painéis de escrita não resume; labs em duas abas é caminho duplicado. Ressalva: nem tudo é formulário aberto — labs abre fechado (só botão "Registrar resultado", `labs-panel.tsx:143-145`) e segurança idem (formulário só ao editar, `overview.tsx:413`); o relatório exagera "dois formulários sempre abertos". Ainda assim, aba de entrada do prontuário com essa densidade = alta. |
| F-21 | CONFIRMADO | 0 skeleton/ActivityIndicator na frente; listas sem pendente/vazio: exames (`screens/patients/emissions.tsx:737` Section sem `list.isPending`, só `list.error`), atestados (`:991`), labs (`labs-panel.tsx:122-141` sem `history.isPending`/vazio), vitais (`overview.tsx:205-232` sem pendente), captura (`capture.tsx:337` "Aguardando transcrição." sem exigir sucesso da query de `:282`). | Este é o achado de carregamento que merece alta: em prontuário, área em branco indistinguível de "sem exames/sem labs" e "aguardando" antes da resposta são risco de leitura clínica errada — exatamente o que o guia #10 chama de erro clínico potencial. Distinto do F-03/F-50 (skeleton): aqui falta o estado, não o formato. Alta mantida. |
| F-22 | CONFIRMADO COM RESSALVA | Mesmas primitivas do F-09: `ui.tsx:1753` chip 32, `:1712` tab 38, `:1737` segmented 36, `:1461/:1472` select 40, `:1689` switchRow 42, nenhum com hitSlop (único hitSlop de `ui.tsx` é o do IconButton, `:732`). | Fato correto; select (40) e switch (42) atendem o "~40dp" do guia e não deveriam constar como violação. É **duplicação do F-09** (mesma primitiva, outros usos). Alta do problema sim, contagem independente não. |
| F-23 | REBAIXAR p/ média | Linha do tempo é card + botão (`chart.tsx:214-232`); padrão idêntico em documentos/emissões/vitais/labs. Mas o botão `Action` tem `minHeight: 44` em todos os tamanhos (`ui.tsx:645-646`) e, como filho de Section (coluna com stretch), ocupa a largura do card — **não é "alvo pequeno"** como afirma o relatório. | Viola #8 na forma (linha não clicável, card alto), mas o alvo existente é grande e rotulado; o custo real é densidade/rolagem, que já é o F-24 (média) da mesma frente. Alta inflada; média, fundível com F-24. |
| F-48 | REBAIXAR p/ média | `screens/library.tsx:304` Dialog do editor + `:356` TemplateSections; `screens/library-template-sections.tsx:87` SelectField "Tipo de campo" (só após "Adicionar campo IA", `target === section.key`); alerta sobre o diálogo em `library.tsx:328` (só se já houver texto). Dialog intercepta voltar p/ teclado (`ui.tsx:315`). | Fato correto, mas é subcaso localizado do F-01/F-17 (mesma primitiva) num editor administrativo de uso ocasional, atrás de uma ação explícita. Como achado independente, média; a alta já está contada na primitiva. |
| F-49 | REBAIXAR p/ média | `screens/controls.tsx:97` botão sempre "Confirmar"; `:86` pendente vira "Aguarde…" — porém com spinner/ícone de atividade (`loading={mutation.isPending}`, `:90`) e título do diálogo = `label` da ação (`:95`), mensagem `confirm` descrevendo a consequência. Contraexemplo ao "toda confirmação": alertas diretos usam verbo ("Trancar", `workspace.tsx:895`; "Descartar"/"Confirmar conclusão", `consultation.tsx:326` e `:354`). | Viola a letra do #4 (botão de confirmação deve repetir a ação), mas o usuário lê título+mensagem com a ação nomeada antes de tocar; risco de confirmar a coisa errada é baixo e a correção é de uma linha na primitiva. "Aguarde…" com spinner não apaga o contexto (o botão continua no lugar). Média, não alta — inclusive porque parte dos casos já tem confirmação digitada (RESTAURAR/APLICAR) antes desta. |
| F-50 | REBAIXAR p/ média | `screens/controls.tsx:34` "Carregando…" único estado pendente; usos em biblioteca/assistente/configurações; curva sem reserva de altura (`screens/medcalc/charts.tsx:62`, gráfico de 230dp em `plot.tsx:10`). Sem flash de vazio (vazio só após sucesso, ex. `library.tsx:564`+`:657`). | Mesmo defeito do F-03, terceira contagem. Sem estado errado e sem bloqueio de tarefa; a curva sem altura reservada é o item mais concreto (shift real de 230dp). Média; fundir com F-03 num único achado de primitiva. |
| F-51 | CONFIRMADO COM RESSALVA | `screens/library.tsx:580-597` fileira de badges (escopo sempre; integrado/padrão/favorito/categoria/ativa condicionais) + `:598` `<Message muted>{row.text}</Message>` sem truncamento; `row.text` é corpo integral p/ modelos (`:127`), prompts (`:144`) e memórias (`:155`). | **"Até 6 badges" é inalcançável:** pelos mapeamentos de `list()` (`library.tsx:118-188`), o máximo simultâneo é 5 (modelo: escopo+integrado+padrão+favorito+categoria; `active` só existe em memórias, que têm no máximo 2) e texto integral só em 3 dos 5 tipos (conhecimento mostra nome do arquivo, timbrado mostra nome da clínica). Corrigido o número, o fato central sustenta alta: lista de modelos/prompts é pilha de documentos com selo em 100% das linhas, e achar um item exige rolar o conteúdo de todos. |
| F-52 | REBAIXAR p/ média | IA: um cartão por papel + descoberta de calculadoras emendada (`screens/settings/ai.tsx:140`, `:168`; lista de até 20 botões em `calculator-discovery.tsx:73`). Horários: disponibilidade+bloqueios c/ formulário aberto+feriados (janela de 365 dias, `schedule.tsx:519`)+locais c/ formulário de criação aberto (`:572` em diante). Backup: política+cópias+restauração+delta (`backups.tsx:185`, `:285`), tudo atrás de `!managed`. Notificações: 21 interruptores (`preferences.tsx:84-150`). | Densidade real, pior em Horários. Mas configurações são tarefa administrativa ocasional, já dividida em páginas na raiz, com guards que escondem seções (managed, permissão de escrita/gestão) — não é a tarefa clínica principal nem esconde exceção. Pelo critério de alta do próprio F3 ("atrapalha a tarefa principal"), é média. Horários isolado beira alta; o pacote de 4 páginas, não. |
| F-53 | CONFIRMADO COM RESSALVA | Idem F-09/F-22: `ui.tsx:1753` chip 32, `:1737` segmented 36, `:1712` tab 38, `screens/settings.tsx:159` themePill 38, `ui.tsx:1614` searchClear ≈23dp, select 40 (`:1461`). | Terceira contagem das mesmas primitivas de toque. Fato correto (chip e limpar-busca são os itens fortes); alta já contada no F-09. |
| F-54 | CONFIRMADO COM RESSALVA | Resolvedor de conflitos exibe JSON cru da base e das alternativas (`screens/settings/delta-sync.tsx:270`, `:281`), dispositivos só por ID truncado (`:81`), prévia de restauração com fatos/projeções e SHA-256 (`screens/settings/backups.tsx:238-242`). Atenuantes: alternativas têm data (`delta-sync.tsx:279`) e versão; prévia informa mesmo-cofre/backup anterior/validade (`backups.tsx:243-248`); resolução exige motivo + digitar RESOLVER (`delta-sync.tsx:294-315`). | Alta se sustenta **só no resolvedor**: escolher a versão ativa de registro clínico lendo `JSON.stringify` é decisão sem leitura possível, com consequência durável. Hash/IDs na prévia e no status são ruído de tela administrativa (baixa/média) e a prévia não é tão cega quanto o relatório sugere — falta data da cópia, mas há contexto humano. Manter alta estreitada ao resolvedor; desmembrar o resto. |
| F-05 (média) | REBAIXAR p/ baixa | Avatar: 4 tons por hash do nome (`ui.tsx:117-124`), tons são tints suaves com iniciais por cima. Grupo: badge com cor **escolhida pelo usuário** ao criar o grupo (`directory.tsx:368-380`, opções Verde/Azul/Rosa/Âmbar) e consistente por grupo (`:414-425`), sempre com o nome escrito. | Avatar por hash é o padrão que o #1 critica, mas em tint suave ele funciona como pista de varredura de lista e não finge significado clínico. Cor de grupo não é arco-íris decorativo do sistema: é codificação de categoria definida pela clínica, com texto junto — exceção razoável do #1. Baixa. |
| F-06 (média) | CONFIRMADO COM RESSALVA | Header do shell com `routeTitles[route.name]` (`workspace.tsx:637`, títulos em `:179-196`) + PageHeader da tela (`ui.tsx:290`) com o mesmo título: Agenda (`daybook.tsx:923`), Pendências (`operations.tsx:119`) etc. Exceções: home mostra BrandMark, não título (`workspace.tsx:627-628`); prontuário e conversa do assistente usam `hideHeader` (`chart.tsx:522`, `assistant.tsx:252`). | Duplicação real nas telas principais, mas não em "todas": detalhe/prontuário já suprimem. E o PageHeader carrega ação e subtítulo, não é só título repetido — a correção precisa realojar a ação, não só apagar uma linha. Média mantida. |

## Duplicações internas do F (mesmo problema contado várias vezes)

O relatório consolidado soma as três frentes sem deduplicar primitivas compartilhadas. Os 20 "altos" contêm pelo menos estes grupos:

1. **SelectField-modal (#3): F-01 = F-17 = F-48.** Uma primitiva (`ui.tsx:423`), três achados altos. Correção única.
2. **Confirmação global sobre diálogo (#3): F-02 ⊃ F-18 e parte do F-48.** F-18 é um caso do mecanismo do F-02; o alerta da biblioteca no F-48 também.
3. **Sem skeleton (#10/#7): F-03 = F-50**, e F-21 é o vizinho distinto (estado ausente/flash) que merece a alta sozinho.
4. **Alvos de toque (#8): F-09 = F-22 = F-53.** Mesmos estilos em `ui.tsx` (chip 32, segmented 36, tab 38), três altos.
5. **Densidade de card/lista (#5/#8): F-23** sobrepõe o F-24 (média) da mesma frente; **F-19/F-20** são telas distintas, sem duplicação entre si.
6. Fora do escopo alto, o mesmo padrão se repete nos médios (avatar por hash F-05/F-26; "Confirmar" genérico F-14/F-49; JSON cru F-28/F-54), o que infla também o total de 73.

**Contagem corrigida dos altos:** 20 ids → **9 problemas únicos de severidade alta** (SelectField-modal; confirmação sobre diálogo; alvos de toque; badges do cabeçalho F-16; densidade da consulta F-19; densidade do resumo F-20; estados de carregamento ausentes F-21; biblioteca F-51; resolvedor de conflitos F-54), 8 ids rebaixados a média e 3 ids que são repetições de alta já contada (F-17, F-22, F-53) além dos subcasos F-18/F-48.

## Erros factuais menores encontrados (não derrubam os achados)

- F-01: evidência `directory.tsx:260` não está dentro de diálogo (é o seletor de ordenação da lista); o exemplo correto é `directory.tsx:107` dentro do diálogo de `:234`.
- F-18: "terceiro diálogo" — é o segundo nível (confirmação sobre o editor); não há terceiro modal simultâneo nesse fluxo.
- F-23: "alvo pequeno" — o botão "Abrir…" tem 44dp e largura do card (`ui.tsx:645`); o problema é a linha morta e a altura do card, não o tamanho do alvo.
- F-49: "toda confirmação destrutiva" — só as via `Save confirm`; alertas diretos já usam verbo no botão.
- F-51: "até 6 badges" — máximo alcançável é 5, e só em modelos; texto integral em 3 de 5 tipos.
- F-09/F-22/F-53: select de 40dp e switch de 42dp atendem o "~40dp" do guia; incluí-los como violação enfraquece o achado (chip 32 e limpar-busca ~23dp bastam).
- F-20: "dois formulários sempre abertos" no resumo — vitais sim; labs e segurança abrem fechados.

## O que sobrevive como prioridade (ordem sugerida)

1. **F-16** — tirar selo/cor do estado normal no cabeçalho (mantendo o negativo explícito em texto): maior ganho clínico por esforço.
2. **F-21** — estados pendente/vazio explícitos onde faltam (exames, atestados, labs, vitais, transcrição): risco de leitura errada, correção localizada.
3. **F-01/F-17/F-48 + F-02** — SelectField inline e confirmação como estado do mesmo diálogo: uma correção de primitiva fecha 5 ids.
4. **F-09/F-22/F-53** — chip e limpar-busca a 44dp (ou hitSlop): uma linha de estilo cada.
5. **F-51** — biblioteca como lista de linhas com detalhe truncado.
6. **F-19/F-20** — hierarquia da consulta e do resumo (estrutural, maior esforço).
7. **F-54 (resolvedor)** — diff legível campo a campo antes de exigir RESOLVER.


---

## Grupos de duplicação entre áreas (para consolidação, sem apagar IDs)

Mesmo problema relatado em mais de uma área/frente. Consolidar = um item de
backlog com vários IDs citados; a correção costuma ser numa primitiva ou num
padrão, não tela a tela.

### 1. Header de segurança do prontuário com 4 badges permanentes (web × Android)
**B-11 = F-16.** Mesma decisão de produto nas duas plataformas: chips
Alergias/Alertas/Problemas/Medicamentos coloridos mesmo vazios + idade em
badge azul. É o alto mais sólido dos dois relatórios; corrigir com uma regra
única (selo só com registro ativo; negativo explícito em texto) nas duas
plataformas.

### 2. Modal dentro de modal / confirmação empilhada (#3)
Web: **A-35, B-05, B-15, C-01, C-16, C-20, D-01, D-22, D-37, D-46, E-22**.
Android: **F-01 = F-17 = F-48** (mesma primitiva `SelectField`), **F-02 ⊃
F-18** e parte de F-48 (confirmação global). No web a maioria já é mitigada
por `<dialog>` nativo (Esc só no topo, foco restaurado) — por isso quase
todas desceram para média; no Android é sistêmico na primitiva e continua
alto. Consolidar por primitiva: web = padrão "confirmação como estado do
mesmo modal"; Android = `SelectField` inline + confirmação como estado do
diálogo (fecha 5 IDs).

### 3. Badge para estado normal (#6, com #1)
**A-10, A-22, A-36, A-38, A-46, B-02, C-04, D-05, D-06, D-10, D-38, E-10,
E-18, F-04, F-11, F-12, F-51, F-58, F-67** (+ grupo 1). Um único critério
resolve todos: selo só para exceção acionável; estado normal em texto ou
nada. É remoção pura, barata, e a maior família de achados da auditoria —
mas quase nenhum item isolado é alto.

### 4. Loading: padrões múltiplos, skeleton ausente ou com formato errado, flash de vazio/estado falso (#10/#7)
Web: **A-01, A-02, A-07, A-08, A-13, A-39, B-08, B-17, B-24, C-07, C-18,
C-19, D-03 (refutado), D-04, D-07, D-08, D-19, D-20, D-28, D-29, D-30, E-01
(refutado), E-02, E-03, E-04, E-14, E-15, E-20, E-27**.
Android: **F-03 = F-50** (sem skeleton, spinner+texto), **F-21** (listas sem
pendente/vazio + flash "Aguardando transcrição"), F-59, F-62, F-63.
Separar na consolidação: (a) **estado falso** (erro/vazio/sem-autorização
antes da resposta: A-01, A-02, D-04, E-04, E-14, F-21) — é o que sustenta
alta; (b) **formato do indicador** (skeleton genérico, spinner vs skeleton:
A-07, A-08, A-39, D-19, D-30, F-03/F-50) — média/baixa. Misturar os dois
inflou vários altos.

### 5. Linha/card não clicável inteiro; alvo pequeno (#8)
Web: **A-29, A-37, B-01, B-19, C-05, C-15, D-13, D-23, D-52, E-12**.
Android: **F-09 = F-22 = F-53** (mesmos estilos de chip/aba/segmentado),
**F-10, F-15, F-23, F-61**. Consolidar em duas primitivas: linha clicável
(web) e mínimos de toque 44dp (Android). Nenhum sustenta alta isolado,
exceto o padrão Android de primitivas.

### 6. Densidade: painéis sempre abertos, superfícies duplicadas (#5)
**A-41, A-43, A-45, B-03, B-10, B-16, C-02, C-03, C-09, C-10, C-11, D-11,
D-12, D-24, D-35, E-05, E-08, E-09, E-13, E-16, E-29, F-08, F-19, F-20,
F-52, F-55, F-56, F-68**. Mesma tela em duas plataformas: resumo do
prontuário **B-16 ≈ F-20**, consulta **C-02 ≈ F-19**, configurações
**E-05/E-08/E-09 ≈ F-52**, biblioteca **D-11 ≈ F-56**. Alta só onde é a tela
principal de trabalho (C-02, F-19, F-20, E-05); o resto é média e pede
screenshot/dado real antes de virar decisão de produto.

### 7. Copy vaga, jargão e ID cru (#4/#2)
**A-03, A-04, A-12, A-16, A-18, A-28, A-32, B-12, B-21, C-06, C-12, C-17,
D-15, D-25, D-26, D-42, D-49, E-06, E-07, E-21, E-23, E-25, F-07, F-12,
F-14, F-49, F-57, F-64, F-69**. Subgrupo com dano real: decisão sobre dado
não identificado (**E-07 = F-54**, conflito delta só por UUID/JSON) e
"Confirmar" genérico em destrutivo (**A-28, C-16, D-42, F-14, F-49** — um
padrão de `ConfirmDialog`/`Save confirm` resolve todos). O restante é
polimento de texto em lote.

### 8. Cor decorativa / cor como código (#1)
**A-22, A-25, A-38, B-02, C-13, D-06, D-10, D-44, D-51, E-38, F-05, F-67**
(+ grupos 1 e 3). Atenção à ressalva recorrente da verificação: cor
escolhida pelo usuário e consistente (grupos B-02/F-05) e cor com legenda
implícita consistente (D-06) não são arco-íris por índice; o defeito
estreito é reutilizar superfícies semânticas (danger/warning/success) para
categoria comum.

### 9. Erro cru / erro sem saída / sucesso sem confirmação (#4/#10)
**A-06, A-18, A-23, A-24, C-18, D-16, D-18, D-26, E-23, E-30, E-31, F-63**.
Padrão único de correção: fato + ação + retry; sucesso com toast/estado
inequívoco. A-06 é o único alto do grupo (falha silenciosa de lock).

### 10. Duplicação de fluxo/tela inteira (#5/#9)
**A-05, A-15** (dois logins/setups e dois frames de auth), **A-11, A-33,
B-23, D-17** (prompts em dois lugares), **E-26, F-06, F-08, F-73** (título/
nav duplicados). Correção é apagar um dos caminhos, não polir os dois.

## Confiabilidade geral

Os relatórios A–F são **factualmente confiáveis e mal calibrados em
severidade**. Em 65 achados conferidos (53 altos + 12 médios), só 3 foram
refutados (D-03, E-01, D-09) — todos pela mesma causa, guard pai
(`VaultAccessGate`/`SessionLayout`) ignorado — e nenhum fato central de
código era fabricado: linhas citadas existem e dizem o afirmado, com
deslizes menores de linha/contagem que não mudam o fato (ex.: C-04 l.73→95,
B-16 7→8 painéis, F-51 6→5 badges). O erro dominante é de julgamento:
"alta" foi usada para violação clara da regra do guia ou risco hipotético,
não para impacto na tarefa, e guards fora do arquivo citado (listeners,
polling, cache compartilhado, `<dialog>` nativo, disclosures fechados)
foram subestimados. Resultado prático: **trate a lista de altos como
candidatos, não como fila** — a fila real são os 23 que sobrevivem (menos
as duplicações do grupo F, ~17 problemas únicos), e a amostra de médios
sugere que o restante do backlog tem proporção parecida de inflação
(metade sustenta a severidade), com pelo menos um médio subestimado
(E-14). Para as próximas auditorias: exigir, em cada achado alto, a
condição exata de disparo e o dano concreto (bloqueio, perda, estado
falso, alerta diluído) — sem isso, nasce médio.
