# Auditoria E — Configurações, auditoria, impressão, captura móvel e cofre nativo

Snapshot: branch `dev`, commit `bad2f74` (24/12/2026), em
`~/workspace/pluma-ui-auditoria/repo`. Somente leitura; nenhum código alterado.
Régua: `guia-ui-unslop.md` (10 regras #1–#10). Segurança clínica/legal tratada
como exceção legítima do guia: confirmações digitadas (RESTAURAR/APLICAR),
avisos de validade de assinatura, retenção e privacidade **não** são achados.
Caminhos relativos a `apps/web/src/` salvo indicação contrária.

**Resumo:** ~238 estados enumerados e auditados pelo código; 39 achados
(12 altos, 19 médios, 8 baixos). O padrão dominante não é enfeite (#1 quase
não aparece: nenhuma borda esquerda colorida no escopo) — é **estado errado
durante o carregamento** (#10: flash de "restrito", "vazio" e defaults falsos
em telas de segurança), **densidade** (#5: seções `general` e `data` empilham
dezenas de painéis/controles abertos) e **copy técnico** (#4) em
administração. Não há modal dentro de modal (#3 conforme) nem link "Ver"
como único alvo, exceto a lista do cofre nativo (#8, E-12).

## 1. Estados enumerados e auditados

Contagem: cada combinação rota/seção × painel/modal ×
carregando/vazio/erro/sucesso/sem-permissão implementada no código conta 1.
● implementado · △ parcial · ○ ausente (vira achado quando importa).

### 1.1 Configurações — Perfil e agenda (`/settings`, `settings/settings-page.tsx`)

| Seção / painel                           | Estados auditados                                                                                                                                                                                                                                               | C   | V   | E   | S   | Sem permissão                    |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --- | --- | --- | -------------------------------- |
| Shell: sub-nav 14 seções, lazy por seção | nav perfil, nav admin visível/oculta, carregando seção (chunk), erro de chunk, aviso restrito                                                                                                                                                                   | ●   | —   | ●   | —   | ●                                |
| `general` Aparência                      | tema claro/escuro/sistema, modo performance on/off                                                                                                                                                                                                              | —   | —   | —   | —   | —                                |
| `general` Editor clínico                 | 3 selects, contador on/off, restaurar padrões                                                                                                                                                                                                                   | —   | —   | —   | —   | —                                |
| `general` Modal de macros                | lista (com/sem macros personalizadas), nova, editar, excluir, exportar, importar (erro/sucesso), confirmar restaurar padrões, erro, sucesso                                                                                                                     | —   | △   | ●   | ●   | —                                |
| `general` Sessão ativa                   | com/sem CRM, com/sem especialidade, conectado/reconectando                                                                                                                                                                                                      | △   | —   | —   | —   | —                                |
| `general` Meu perfil clínico             | formulário, salvando, sucesso, erro                                                                                                                                                                                                                             | —   | —   | ●   | ●   | —                                |
| `general` Meu PIN                        | não configurado, configurado, bloqueado após erros, ativar/alterar, remover, sucesso, erro                                                                                                                                                                      | —   | ●   | ●   | ●   | —                                |
| `general` Alterar senha                  | formulário, sucesso, erro                                                                                                                                                                                                                                       | —   | —   | ●   | ●   | —                                |
| `general` Assinatura ICP-Brasil          | consultando métodos, erro de consulta, 8 métodos disponível/opcional/indisponível, identidade vinculada/não, certificados Windows (lista/vazio/erro, vencendo), teste de assinatura por método (aguardando/erro/sucesso), baixar VIDaaS Connect (pendente/erro) | ●   | ●   | ●   | ●   | painel some sem `clinical:write` |
| `general` Google Agenda                  | carregando vínculo, desconectado, aguardando autorização, conectado, sincronizando, token expirado, erro, escolher calendário/direção, salvar                                                                                                                   | ●   | —   | ●   | ●   | sem botões sem `clinical:write`  |
| `general` Documentação                   | link único                                                                                                                                                                                                                                                      | —   | —   | —   | —   | —                                |
| `access` Endereços                       | verificando, erro+retry, só-local (admin/não-admin), lista de endpoints, copiar link, testar conexão (pendente/ok/erro)                                                                                                                                         | △   | ●   | ●   | ●   | aviso p/ não-admin               |
| `access` Modal conectar celular (QR)     | verificando endereços, sem rota HTTPS, gerar QR, QR gerado, copiar link/token, erro                                                                                                                                                                             | ●   | ●   | ●   | ●   | sem token p/ não-admin           |
| `access` Configurar Tailscale            | porta válida/inválida, comando copiado, erro ao copiar                                                                                                                                                                                                          | —   | —   | ●   | ●   | só admin                         |
| `access` Banco e rede                    | com dados, sem dados ("—")                                                                                                                                                                                                                                      | ○   | —   | —   | —   | —                                |
| `schedule` Horários                      | selecionar profissional, erro, editor de faixas, vazio de faixas, modal nova/editar faixa, remover faixa                                                                                                                                                        | ○   | ●   | ●   | ●   | painel some sem `clinical:write` |
| `schedule` Bloqueios                     | formulário aberto/fechado, carregando, vazio ativo/encerrado, lista, remover, erro                                                                                                                                                                              | ●   | ●   | ●   | ●   | ações gated                      |
| `schedule` Feriados                      | oculto, carregando, vazio, lista bloqueado/liberado, ver mais, erro                                                                                                                                                                                             | ●   | ●   | ●   | —   | switch gated                     |
| `schedule` Locais                        | carregando, vazio, lista, modal novo local, remover, erro                                                                                                                                                                                                       | ●   | ●   | ●   | ●   | ações gated                      |
| `services`                               | carregando, busca sem resultado, lista ativo/inativo, modal novo/editar, modal remover, erro, somente leitura                                                                                                                                                   | ●   | ●   | ●   | ●   | sem botões                       |
| `notifications`                          | carregando, erro+retry, permissão do navegador (concedida/bloqueada/indisponível/não pedida), matriz categorias×tempos, prazos, resumo diário, salvando, sucesso, erro, somente leitura                                                                         | ●   | —   | ●   | ●   | form desabilitado                |
| `trash` (+ `/settings/trash`)            | sem permissão, carregando, vazio, lista com filtro/busca, erro, restaurado                                                                                                                                                                                      | ●   | ●   | ●   | ●   | ●                                |

Subtotal perfil e agenda: ~86 estados.

### 1.2 Configurações — Administração (gate `settings:manage`; `ai` exige `clinical:write`)

| Seção / painel                                                                                                     | C                                | V                       | E                      | S                        | Sem permissão                    |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------- | ----------------------- | ---------------------- | ------------------------ | -------------------------------- |
| Aviso de acesso restrito (deep-link)                                                                               | ○ flash (E-01)                   | —                       | —                      | —                        | ●                                |
| `vault` cofre local (5 sub-cards: auto-desbloqueio, inatividade, LAN, chave de recuperação, senha mestra, trancar) | ○ defaults falsos (E-03)         | —                       | △                      | ●                        | ● shell                          |
| `vault` cofre hospedado (managed)                                                                                  | ○ idem                           | —                       | ○                      | —                        | ● shell                          |
| `data` histórico clínico + jobs                                                                                    | ○                                | ● mas pisca (E-04)      | △ erro em outro painel | △ linha do job           | ●                                |
| `data` recuperação + jobs                                                                                          | ○                                | ○ lista vazia muda      | ●                      | △                        | ●                                |
| `data` restaurar (upload/prévia/aplicar)                                                                           | △                                | —                       | ●                      | ●                        | oculta se managed                |
| `data` rotinas (2 fieldsets)                                                                                       | ○ ausente até policy             | —                       | ●                      | ○ salvar sem feedback    | oculta se managed                |
| `data` delta exportar/importar                                                                                     | △                                | △ conflitos pisca vazio | ● no fim do painel     | ● toast+recibo           | oculta se managed                |
| `data` conflitos + resolvedor inline                                                                               | ●                                | ●                       | ●                      | ○ fecha sem aviso        | ●                                |
| `data` dados locais do Desktop                                                                                     | —                                | some fora do Electron   | ●                      | —                        | ●                                |
| `team` usuários (criar+lista)                                                                                      | ○                                | ○                       | ● único                | ●                        | △                                |
| `team` sessões / redefinir senha inline                                                                            | ●                                | ● mas também no erro    | △                      | ●                        | —                                |
| `team` pareamento QR + histórico                                                                                   | ●/○                              | ●/○ oculto              | ●                      | ●/○ revogar sem feedback | ●                                |
| `telemetry` preferências + diagnósticos                                                                            | △ texto                          | △ tabela vazia          | △ sem retry            | ○                        | ●                                |
| `resources` lista, lote, detalhe, progresso, Strata, importar                                                      | ●                                | ○ "0 de 0"              | ● retry                | △                        | ● + não-suportado                |
| `ai` execução nativa, guia/serviços, 6 provedores, calculadoras                                                    | △                                | ●                       | △                      | ●                        | clinician edita; managed leitura |
| `integrations` chaves API + modal token; MCP + modal salvar/testar                                                 | ●                                | ●                       | △ sem retry            | ●                        | ● shell                          |
| `documents` cabeçalho/rodapé                                                                                       | ● mas erro=loading eterno (E-02) | —                       | ● mutação              | ●                        | ● shell                          |

Subtotal administração: ~98 estados. Fato transversal: **nenhum skeleton** nas
configurações (grep `Skeleton` = 0 no escopo); o padrão é `LoadingNotice`
(ícone animado + texto, `components/ui/primitives.tsx:287-306`) — e nem ele é
usado em vault, backup, usuários, pareamento e status do delta.

### 1.3 Auditoria, impressão, captura, cofre nativo, 404

| Rota / estado                                                                                                                                                                                                                                                               | C          | V                      | E                  | S                 | Sem permissão      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------------- | ------------------ | ----------------- | ------------------ |
| `/audit` sem `audit:read` (aviso + voltar)                                                                                                                                                                                                                                  | —          | —                      | —                  | —                 | ●                  |
| `/audit` lista (skeleton, eventos, filtros busca/tipo/período, ocultar leituras, exportar CSV, copiar ID)                                                                                                                                                                   | ● skeleton | ● 3 vazios distintos   | ● +retry           | ● toast           | ●                  |
| `/print/*` formal ×3 (receita/exame/atestado): acesso indisponível, conferindo revisão, erro+retry, bloqueado/não dispensável, papel imprimível, candidato eletrônico elegível/não elegível, original assinado, original histórico, erro ao imprimir                        | ●          | —                      | ●                  | ●                 | ●                  |
| `/print/patients/$id/summary`: preparando, erro, documento + imprimir                                                                                                                                                                                                       | ●          | —                      | △ sem retry (E-30) | ●                 | via gate           |
| Documento impresso (4 tipos)                                                                                                                                                                                                                                                | —          | blocos "Sem registro." | —                  | —                 | —                  |
| `/capture/$encounterId` token QR: auth expirada, conectando/conectado/offline, idle/iniciando/gravando/finalizando, aviso, erro, wake lock (ativo/indisponível/pendente), notas editável/não, transcrição vazia/prévia/final, abrir no app Android, confirmar sair gravando | △          | ●                      | ●                  | ●                 | ● token            |
| `/capture` sessão: sem IA/concluído, erro do atendimento, sem transcrição configurada, idem gravação/notas/transcrição                                                                                                                                                      | △          | ●                      | ●                  | ●                 | botão desabilitado |
| `/vault/patients`: busca (carregando/erro/vazia/lista/paginação), cadastro (formulário/erro/sem permissão)                                                                                                                                                                  | ●          | ●                      | ●                  | navega ao detalhe | cadastro some      |
| `/vault/patients/$id`: carregando, erro+voltar, somente leitura, edição+motivo, sucesso, conflito 409+recarregar                                                                                                                                                            | ●          | —                      | ●                  | ●                 | ●                  |
| 404 clínico e 404 cofre nativo                                                                                                                                                                                                                                              | —          | —                      | —                  | —                 | —                  |

Subtotal: ~54 estados. **Total da área E: ~238 estados auditados.**

## 2. Achados

Formato: ID — tela/estado · regra · severidade · esforço. Evidência com
arquivo:linha e trecho curto.

### Altos

**E-01 — Shell de configurações, deep-link admin · #10 · alta · P.**
`settings/settings-page.tsx:215-223,322` — com a sessão pendente, `user` é
`undefined`, `canAccessSection` retorna falso e o admin que abre
`?section=vault` vê "Seção restrita ao administrador" e a sub-nav sem
Administração até a sessão chegar; depois tudo salta (#7). Estado errado
piscando, análogo ao flash de vazio do guia. Correção: enquanto
`session.isPending`, mostrar carregamento e reservar a nav; nunca o aviso
restrito.

**E-02 — `documents` e `data` · #10/#7 · alta · P.**
`settings/settings-page.tsx:400-407` — `settings.data ? form : "Carregando
cabeçalho de documentos..."`: se a query erra, loading infinito sem erro nem
retry. Idem linha 378: o painel delta só monta quando `vault.data` chega
(surge empurrando "Dados locais") e some em silêncio se a query erra.
Correção: três estados explícitos (carregando/erro+retry/conteúdo) nos dois.

**E-03 — `vault` · #10 · alta · P.**
`settings/vault-security-panel.tsx:34-41,114-115,160` — sem estado de
carregamento/erro da query de status: durante a espera (e no erro) o painel
renderiza completo com defaults inventados — inatividade "Desativado", LAN
desmarcado, "Indisponível neste sistema operacional", "Trancar cofre"
habilitado. Em tela de segurança, default falso é pior que spinner. Faltam
também erro de `inactivityMutation` e de `lockVaultMutation` (trancar não
tem feedback nenhum). Correção: gate de loading/erro+retry antes do painel;
erro inline nas duas mutações.

**E-04 — `data`/backup · #10/#7 · alta · M.**
`native-backup-panel.tsx:122-123,160-172` — enquanto policy/jobs carregam,
pisca "Nenhuma versão clínica publicada." + "Configure o histórico clínico
abaixo para começar." (falso), painéis de restaurar/rotinas aparecem e, se o
cofre for managed, desaparecem. A lista de recuperação vazia não tem texto.
Correção: um estado de carregamento da seção até policy+jobs resolverem;
vazio só após resposta confirmada.

**E-05 — `data` é a seção mais densa do app · #5 · alta · G.**
Quatro painéis de backup (21 `Field`, 17 checkboxes só em
`native-backup-panel.tsx`) + 2 do delta + dados locais, tudo aberto:
histórico, recuperação, restaurar, rotinas com 2 fieldsets (~30 controles:
compressão, RFC 3161/PEM/OID, agendas duplicadas para 2 rotinas, pastas,
espelhos, retenção), exportar/importar/conflitos. A tarefa típica ("criar
cópia", "restaurar") compete com configuração rara. Correção: rotinas e
avançados recolhidos em `<details>`/sub-aba "Avançado" — padrão que já
existe no código (`settings/local-resources-section.tsx:168,375`); manter
visíveis status, criar cópia e restaurar.

**E-06 — Copy técnico sem explicação em Administração · #4 · alta · M.**
Exemplos literais: "envelopes da chave mestra (VMK) em vault.meta.json"
(`settings/vault-security-panel.tsx:134`), "Re-encapsula a mesma VMK" (355),
"127.0.0.1 / ::1… sem enumerar perfis" (249-251), "Prévia validada: X fatos
e Y projeções" (`native-backup-panel.tsx:341`), "Carimbo de tempo RFC 3161 /
Certificados (PEM) / OID" (706-752), "Fuso horário IANA" (821), "integridade
Merkle" (`settings/vault-delta-panel.tsx:474`), "Cloud ZDR" sem expandir
(`settings/ai-settings-section.tsx:257`), "via /v1/systemone (decisão em uma
passada sem geração de tokens)" (277), "PostHog/OTLP"
(`settings/telemetry-settings-section.tsx:96-97`), seção Integrações sem uma
frase do que API/MCP fazem aqui (`settings/integrations-section.tsx:18-26`),
"Escopos/Tipo: Membro/Sistema" sem definir (`settings/api-keys-panel.tsx:213-225`).
O médico administrador não tem como decidir com isso. Correção: nomear pelo
efeito ("senha que protege o cofre", "nuvem que não retém dados") e mover o
termo técnico para detalhe recolhido.

**E-07 — Conflito do delta identificado só por UUID · #4 · alta · M.**
`settings/vault-delta-panel.tsx:608` lista o `streamId` cru; o resolvedor
repete o UUID (703) e rotula "Alternativa 1/2 (vN)" sem dizer de qual
computador veio cada versão (738-764) — decisão clínica sobre qual versão
prevalece, sem identificar paciente/registro nem origem. O campo "Abrir
revisão por ID de fluxo (UUID, opcional)" fica sempre visível (629).
Correção: título humano do registro (tipo+nome/data) e origem por
alternativa; UUID em detalhe recolhido.

**E-08 — `general` empilha 8 painéis · #5 · alta · M.**
`settings/general-settings-section.tsx:167-251` — Aparência, Editor clínico,
Sessão ativa, Meu perfil, Meu PIN, Alterar senha, Assinatura ICP-Brasil,
Google Agenda e Documentação, todos abertos numa rolagem só. A tarefa da
seção ("meu perfil") está enterrada entre tema, macros e diagnóstico de
assinatura. Correção: perfil/PIN/senha primeiro e visíveis; aparência/editor
compactos; assinatura e documentação recolhidos ou em sub-seção própria.

**E-09 — Assinatura: catálogo de 8 métodos sempre aberto · #5/#2 · alta · M.**
`settings/signing-diagnostics-panel.tsx:104-185` lista os 8 métodos
(VIDaaS/Bird ID/SafeID/A1/A3/Windows/externo/SERPRO) com detalhe técnico de
cada um, inclusive os "opcional — não configurado", mais lista de
instruções (150-160) e, no painel pai, dois parágrafos e dois links externos
(`general-settings-section.tsx:209-235`) que repetem parte das instruções.
Quem só quer saber "posso assinar?" lê um catálogo. Correção: mostrar o
método pronto/vinculado e recolher os demais em "Outros métodos"; uma única
fonte de instruções.

**E-10 — Auditoria: badge em 100% das linhas · #6 · alta · P.**
`audit-page.tsx:235-239` — todo evento ganha selo "Leitura" ou "Alteração"
(azul). Como o padrão oculta leituras (`hideReads=true`, linha 90), na
prática quase toda linha visível tem o mesmo badge azul "Alteração": selo
que não distingue nada e ainda duplica o rótulo da ação. Correção: sem selo
para alteração (o normal aqui); marcar só a exceção que merece atenção, ou
texto comum para leitura quando exibida.

**E-11 — Captura móvel: telemetria técnica durante a consulta · #5/#4 · alta · P.**
`mobile-capture/mobile-capture-page.tsx:209-222` — "Quadros em fila" e
"Quadros confirmados" com contadores crus, sempre visíveis no celular
durante o atendimento. Nenhuma decisão do médico depende desses números; se
a fila travar, o que importa é um aviso ("áudio atrasado — verifique a
conexão"). Correção: manter duração e estado; fila/confirmados viram aviso
só quando fora do normal (exceção, #6).

**E-12 — Cofre nativo: só o nome é clicável · #8 · alta · P.**
`native-vault/patients.tsx:119-130` — na lista de pacientes, o alvo é só o
link com o nome sublinhado; o restante da linha (CPF, respiro) é morto, sem
hover de linha. É o único "View" disfarçado do escopo. Correção: linha
inteira como link, com destaque de ponta a ponta e chevron opcional.

### Médios

**E-13 — Cofre nativo: cadastro permanente compete com a busca · #5 · média · M.**
`native-vault/patients.tsx:61-92` — em desktop, o formulário completo de
cadastro fica sempre aberto ao lado da busca, mesmo quando a tarefa é só
localizar. Correção: busca primeiro; cadastro atrás de "Cadastrar paciente"
que expande (no mobile a ordem já prioriza a busca, `order-first`).

**E-14 — Delta/conflitos: flash de "nenhum conflito" · #10 · média · P.**
`settings/vault-delta-panel.tsx:304-310,621-625` — sem loading do status:
badge e caixa de dispositivos surgem depois (shift) e "Nenhum conflito
pendente de revisão neste cofre." aparece antes da resposta — falso negativo
em revisão clínica. "Exportar" fica habilitado durante a espera. Correção:
reservar caixa/badge; vazio só após `status`.

**E-15 — Carregamento inconsistente · #10 · média · M.**
Quatro padrões no escopo: `LoadingNotice` (ai, api, mcp, calculadoras,
conflitos, trash, services), texto solto ("Carregando..."
`settings/telemetry-settings-section.tsx:69`; "Consultando os recursos de
IA…" `settings/ai-setup-guide.tsx:66`; "Verificando endereços do servidor…"
`settings/connect-qr-card.tsx:134`; "Consultando métodos disponíveis…"
`settings/signing-diagnostics-panel.tsx:101`), nada (usuários
`settings/users-panel.tsx:228-229`; histórico de pareamento; execução nativa
pisca "Não autorizado" `settings/native-execution-panel.tsx:44`; horários
da agenda, E-27), e ícone-no-botão. Sessões mostram "Nenhuma sessão ativa."
também no erro (`settings/users-panel.tsx:287-310`). Correção: um
skeleton/notice único por formato; vazio ≠ erro.

**E-16 — Densidade em `ai`/`resources`/`telemetry` · #5 · média · M.**
`ai` empilha painel nativo + guia com lista de serviços + 6 fieldsets de
provedor + lista inteira de calculadoras com busca/filtro sempre aberta
(`settings/calculator-discovery.tsx:74-108`). `resources` empilha
lote+fila+nav+detalhe+Strata+importar. `telemetry` despeja
RSS/CPU/VRAM/processos/fila/tabela/histórico de 30 dias sem hierarquia
(`settings/telemetry-settings-section.tsx:130-225`). Correção: calculadoras
e Strata recolhidos; diagnósticos atrás de "Detalhes técnicos".

**E-17 — Texto e status duplicados · #2 · média · M.**
Descrição em todo sub-card do cofre e de cada painel de backup, repetindo a
distinção histórico×recuperação 4 vezes (`native-backup-panel.tsx:146-151,
177-181,228-232,628-631`); sucesso em dobro toast+output
(`settings/ai-settings-section.tsx:84,172`; delta exportar/aplicar;
copiar chave `settings/api-keys-panel.tsx:183-184`); status do recurso em 4
lugares (`settings/local-resources-section.tsx:266-286,327,442-444,495-499`);
título da seção repetindo o rótulo da nav. Correção: um canal por fato;
cortar descrição que repete o título.

**E-18 — Badges no estado normal (além de E-10) · #6 · média · P.**
Serviço "Ativo" verde em toda linha (`settings/services-settings-section.tsx:152-154`);
endpoint com badge "HTTPS"/"Uso local" em toda linha e tom por provedor sem
legenda (`settings/local-access-settings.tsx:205-206`); URL do QR dentro de
badge colorido por provedor (`settings/connect-qr-card.tsx:19-27,142-144`);
chave de API "Ativa" verde + um badge por escopo, até 12
(`settings/api-keys-panel.tsx:83-95`); badge em todo serviço de IA
(`settings/ai-setup-guide.tsx:87-104`); MCP com badge sempre + segundo
"Inativo" (`settings/mcp-panel.tsx:68-83`); recurso com até 3 badges cinza
(`settings/local-resources-section.tsx:442-444`); Google Agenda com badge
verde "conectado" (`settings/calendar-integration-panel.tsx:53-55`); tipo
do item da lixeira em badge em toda linha (`settings/trash-data-section.tsx:135`).
Correção: selo só para exceção (inativo, revogada, indisponível, falha,
atualização); o resto em texto.

**E-19 — Layout shift com jobs e progresso · #7 · média · M.**
Barra sticky de operação surge empurrando a seção
(`settings/local-resources-section.tsx:137-150`); altura do progresso muda
por fase e o botão Cancelar vem antes da barra indeterminada
(`settings/local-resource-progress.tsx:85-112`); jobs de backup com poll de
1,5s inserem linhas no topo empurrando restaurar/rotinas
(`native-backup-panel.tsx:28-32,210-223`); outputs de sucesso persistem e
empurram o resto. Correção: reservar a faixa de progresso, ordem fixa
fase→barra→cancelar, altura mínima dos blocos assíncronos.

**E-20 — Progresso de job inconsistente · #10/#4 · média · M.**
Resources é o padrão bom (fase nomeada, %, velocidade, ETA). Backup só troca
o ícone do botão, sem % nem rótulo pendente em criar/enviar/validar/restaurar
(`native-backup-panel.tsx:195-198,258-267,315-319,365-367`). Execução nativa
mostra a fase crua em inglês — `{resource.job.phase}` = "downloading 42%" —
sem barra (`settings/native-execution-panel.tsx:119-127`). Correção:
reutilizar o componente de progresso e fases traduzidas; botão pendente
sempre com verbo ("Criando cópia…").

**E-21 — Botões vagos e disabled sem motivo · #4 · média · P.**
Verbos sem objeto: "Testar/Reparar/Atualizar/Instalar"
(`settings/local-resources-section.tsx:527-556`), "Revogar" (pareamento,
chaves), "Copiar/Concluir" (`settings/api-keys-panel.tsx:191-193`), remover
recurso só com ícone; "Tentar novamente falhas" (231) é agramatical. Regra
de senha mínima (8/12) nunca é dita e o botão só desabilita
(`settings/vault-security-panel.tsx:176,299,390-395`;
`settings/profile-security.tsx:215` exige 8 sem dizer; backup 309); opções
desabilitadas do provedor de IA sem porquê
(`settings/ai-settings-section.tsx:243-258`). Correção: verbo+objeto; regra
no rótulo do campo; motivo junto ao disabled.

**E-22 — Confirmações inconsistentes · #3/#4 · média · P.**
Não há modal aninhado, mas o critério varia: remover usuário/chave/MCP/
serviço confirma em diálogo; "Descartar minhas prévias pendentes"
(`native-backup-panel.tsx:200-202`), revogar sessão/token, trocar papel para
Administrador no `<select>` (`settings/users-panel.tsx:242-259`), remover
local/bloqueio/faixa da agenda (`settings/schedule-settings-section.tsx:282`,
`agenda/schedule-blocks.tsx:285`, `settings/schedule-availability.tsx:106`)
e excluir macro (`components/clinical-editor-macros-dialog.tsx:158`) executam
direto. Modais de chave/MCP sem "Cancelar" visível no formulário. Correção:
confirmar só o irreversível, sempre no mesmo padrão, com Cancelar explícito;
o reversível ganha "Desfazer".

**E-23 — Erro longe, genérico ou sem saída · #4 · média · M.**
Um único `failure` para 8 fontes no painel de recuperação
(`native-backup-panel.tsx:113-121,205-209`); mesmo desenho em usuários e
delta (erro no rodapé, longe da ação). `error.message` cru do servidor em
quase tudo (captura `mobile-capture-page.tsx:113,276`; cofre nativo
`patients.tsx:75,110,171`). Erro em cor muted/sem cor de perigo e sem retry
em telemetry/integrações/Strata (`settings/telemetry-settings-section.tsx:120`;
`settings/api-keys-panel.tsx:62,256`; `settings/mcp-panel.tsx:47,282`).
Último erro do Google Agenda em texto muted, sem `role=alert`
(`settings/calendar-integration-panel.tsx:73-75`). Correção: erro junto à
ação, "o que houve + o que fazer", retry onde a leitura falhou.

**E-24 — Listas que escondem o essencial e exibem o ruído · #5/#4 · média · P.**
Jobs cortados em 8 sem aviso (`native-backup-panel.tsx:166,211`); linhas de
recuperação sem data (só as clínicas têm) — cópias indistinguíveis; SHA-256
completo em toda linha (472-476) e nos recibos do delta. Telemetry renderiza
tabela vazia e só depois "Nenhuma operação registrada"
(`settings/telemetry-settings-section.tsx:183-225`). Correção: data em toda
linha, "mostrando as 8 mais recentes", hash em detalhe, vazio no lugar da
tabela.

**E-25 — Aviso restrito e managed imprecisos · #4 · média · P.**
O aviso lista as seções mas omite IA — quem cai em `?section=ai` sem
`clinical:write` lê sobre cofre/backups (`settings/settings-page.tsx:184-188`).
Cofre hospedado diz "Você pode bloquear sua sessão individual" sem nenhum
botão no painel (`settings/vault-security-panel.tsx:120-125`). Correção:
aviso por seção; ação presente ou frase removida.

**E-26 — "Sessão ativa" duplica o perfil · #5/#2 · média · P.**
`settings/general-settings-section.tsx:171-203` repete nome, CRM e
especialidade logo acima do formulário "Meu perfil clínico"
(`settings/profile-security.tsx:42-53`), e acrescenta "Conexão em tempo
real: Conectado" — metadado que já vive no cabeçalho do app. Correção:
remover o painel; perfil de acesso, se importar, vira uma linha no perfil.

**E-27 — `schedule`: horários sem loading e painel que some · #10/#4 · média · P.**
`settings/schedule-settings-section.tsx:51-84` — enquanto profissionais/
disponibilidade carregam, o select fica em "Selecione" e o editor
simplesmente não existe (só há estado de erro); sem `clinical:write`, o
painel "Horários de atendimento" some sem explicação, enquanto bloqueios/
feriados/locais continuam visíveis. Correção: loading nomeado no painel e,
para somente leitura, horários visíveis desabilitados ou aviso de permissão.

**E-28 — `access`: "Banco e rede" é metadado técnico para todos · #5/#4 · média · P.**
`settings/local-access-settings.tsx:9-55` — caminho do banco, driver, host e
nota "criptografados com AES-256-GCM… cabeçalho SQLite" sempre visíveis,
inclusive para quem não administra, exibindo "—" enquanto carrega. Nenhuma
decisão de quem conecta o celular depende disso. Correção: recolher em
"Detalhes técnicos" (ou só admin) e cortar a nota criptográfica da tela de
acesso.

**E-29 — Impressão formal: painéis laterais competem com o documento · #5 · média · M.**
`print-page.tsx:179-278` — ao lado do documento ficam, todos abertos: painel
de imprimir, um painel por original arquivado (inclusive históricos, com
ações completas) e o painel de assinatura. Quem veio imprimir uma cópia
precisa separar o que é ação atual do que é arquivo. Correção: ação atual
(imprimir ou assinar) em destaque; originais históricos recolhidos em
"Versões assinadas anteriores".

**E-30 — Resumo impresso e acesso indisponível: erro sem saída · #4 · média · P.**
`print-page.tsx:305` — erro do resumo é só "Não foi possível carregar o
resumo do prontuário." em `EmptyState`, sem retry (o formal tem, linhas
186-203); idem "Acesso indisponível." (37) sem ação nem explicação.
Correção: mesmo padrão do formal — erro + "Tentar novamente" e, no acesso,
o que fazer.

**E-31 — Captura: estados terminais sem ação e botão desabilitado mudo · #4 · média · P.**
`mobile-capture/mobile-capture-page.tsx:99-124` — "atendimento concluído",
"modo sem IA", erro e "sessão expirada" são só um parágrafo, sem botão nem
próximo passo na tela do celular. Sem transcrição configurada, o botão de
gravar desabilita e aparece apenas um link solto "Configurar transcrição"
(143-148, `transcription-setup.tsx`), sem dizer que é por isso que não
grava. Correção: frase + ação em cada estado terminal; motivo junto ao
botão desabilitado.

### Baixos

**E-32 — Descrições que repetem o rótulo em `general` · #2 · baixa · P.**
"Aparência — Tema visual e animações deste dispositivo" + "Tema da interface
— Modo claro ativo em todo o prontuário…" (`general-settings-section.tsx:33-41`);
"Editor clínico — Preferências de leitura deste dispositivo" (103-105);
"Meu perfil clínico — Dados locais exibidos na seleção de perfil e no
cabeçalho do sistema" (`profile-security.tsx:42-45`). Correção: cortar as
descrições; o rótulo e o controle já dizem.

**E-33 — Filtros sempre abertos em listas curtas · #5 · baixa · P.**
Lixeira com busca + 9 pílulas de tipo sempre visíveis
(`settings/trash-data-section.tsx:83-115`); serviços com busca permanente
(`settings/services-settings-section.tsx:132-140`); auditoria com 3 filtros

- checkbox + exportar para os últimos 100 eventos (`audit-page.tsx:159-223`),
  subtítulo que repete o título (149-151) e ícone decorativo ocupando o lugar
  de ação do cabeçalho (157). Correção: busca/filtro recolhidos ou só quando a
  lista passa de um tamanho útil; cortar subtítulo e ícone.

**E-34 — Notificações: matriz sem explicação das categorias · #4/#5 · baixa · P.**
`settings/notifications-settings-section.tsx:172-219` — grade categorias ×
tempos ("Ao receber/Aberta há 15 min/Aberta há 1 h") sem dizer o que cada
categoria avisa nem o que "aberta" significa. Correção: uma linha de
descrição por categoria ou rótulos que se explicam ("Pendência aberta há
15 min").

**E-35 — Captura: avisos permanentes · #2 · baixa · P.**
"Tela mantida ativa durante a gravação" / "A tela será mantida ativa quando
possível" exibido mesmo parado (`mobile-capture-page.tsx:266-272`);
"Aguardando transcrição." como estado vazio permanente antes de gravar
(343-352). Correção: aviso de tela só durante a gravação (e só o
indisponível, que exige ação); vazio da transcrição só depois de gravar.

**E-36 — Cofre nativo detalhe: somente leitura mal sinalizado · #4 · baixa · P.**
`native-vault/patients.tsx:254,309-311` — formulário inteiro desabilitado e
o aviso "Acesso somente para leitura." só no fim, depois de todos os campos;
o campo de motivo some sem explicação. Correção: aviso no topo do painel.

**E-37 — Modal de macros denso · #5 · baixa · P.**
`components/clinical-editor-macros-dialog.tsx:103-259` — lista completa +
formulário + exportar/importar/restaurar, tudo aberto no modal; a confirmação
de restaurar é inline (conforme #3), mas o conjunto cobra rolagem para a
tarefa comum (editar uma macro). Correção: formulário só ao editar/criar;
ações de arquivo em menu ou rodapé discreto.

**E-38 — Documento impresso: enfeite mínimo, mas timbrado colorido · #1 · baixa · P.**
O documento em si é sóbrio: sem badges, sem bordas coloridas, rodapés de
validade em texto (`print-page.tsx:48-75,420-540`). A única cor é a do
timbrado configurado pela clínica (`accentColor` na borda, no nome e no
selo, linhas 344-373) — identidade, exceção legítima do guia; registrar só
para não virar cor decorativa adicional. Blocos vazios do resumo imprimem
"Sem registro." em 8 seções (536-537): no papel, seção vazia poderia sumir.

**E-39 — Sucesso que persiste e empurra · #7/#2 · baixa · P.**
Outputs de sucesso ("Perfil atualizado.", "PIN rápido atualizado.",
"Cadastro atualizado.", feedback da lixeira) ficam na tela até a próxima
ação, deslocando o conteúdo abaixo (`profile-security.tsx:194,325,328`;
`native-vault/patients.tsx:280-284`; `settings/trash-data-section.tsx:117-121`).
Correção: toast ou output com altura reservada/expiração.

## 3. Conformidades

1. **Confirmação proporcional e literal no irreversível:** digitar
   RESTAURAR/APLICAR/RESOLVER inline com prévia do efeito
   (`native-backup-panel.tsx:338-368`; `settings/vault-delta-panel.tsx:485-542,780-806`)
   e diálogos destrutivos com nome do alvo e botão que repete a ação
   (`settings/users-panel.tsx:118-123`; `settings/api-keys-panel.tsx:103-108`;
   remover serviço `settings/services-settings-section.tsx:294-309`).
2. **Progresso de download exemplar:** fase nomeada, barra, bytes/%,
   velocidade, ETA e cancelar com objeto (`settings/local-resource-progress.tsx:40-99`)
   — é o padrão que E-20 pede para replicar.
3. **Auditoria bem resolvida nos estados:** skeleton de lista no formato
   final (`audit-page.tsx:224-225`, `components/page-skeleton.tsx:29-44`),
   três vazios distintos (só leituras / filtros / nenhum evento, 275-301),
   leituras ocultas por padrão com contagem, erro com retry. O problema é só
   o badge (E-10).
4. **Impressão fail-closed e copy literal de validade:** nada imprime sem
   conferir revisão e original assinado; botões dizem "Imprimir cópia em
   papel (sem validade digital)" e "Imprimir cópia interna do prontuário"
   (`print-page.tsx:120-148,223-229,314-317`); documento impresso sem enfeite
   (E-38).
5. **Captura com ação principal exemplar e 404 simples:** botão grande
   verbo+objeto por fase ("Iniciar/Parar gravação", `mobile-capture-page.tsx:189-242`),
   fases nomeadas ("Gravando · você já pode falar"), confirmação ao sair
   gravando como diálogo único (`recording-navigation.tsx`); 404 clínico e do
   cofre com título literal, uma frase e duas saídas (`router.tsx:404-460`).
   Lixeira também acerta: vazio só após a resposta e sem-permissão explícito
   (`settings/trash-data-section.tsx:79-128`).

## 4. Não verificável só pelo código

- CLS real e duração dos flashes de E-01/E-04/E-14 (rede/CPU reais), e se o
  skeleton da auditoria combina com a altura final das linhas.
- Comportamento do `Dialog` de `@pluma/ui` e do `<dialog>` de macros: foco
  inicial, Esc, empilhamento com toast, retorno de foco.
- Duração/posição dos toasts; contraste nos dois temas; sub-nav horizontal
  de configurações no mobile; alvos de toque reais na captura.
- Conteúdo real de `error.message` vindo do servidor (E-23) e dos textos de
  status de jobs/recursos.
- Estados dependentes de ambiente: cofre managed, Electron local/remoto,
  bridge nativa, hardware/GPU, Strata, certificado Windows real, permissão
  de microfone e wake lock no aparelho.
- #9 (referências a apps reais) exigiria os PRs, fora do snapshot. No código
  não há sinal de fluxo inventado fora de padrão: configurações em sub-nav,
  QR de pareamento, lixeira com restaurar e impressão com prévia seguem
  convenções conhecidas.
