# G — Screenshots dos estados de interface (Pluma Health, dev bad2f74)

**73 screenshots** em `~/workspace/pluma-ui-auditoria/screenshots/` (desktop 1440×900 salvo indicação; mobile 390×844 nos `40–45`). App rodado localmente com cofre sintético temporário (`/tmp/pluma-audit-vault/`), usuário sintético "Dra. E2E" e uma paciente sintética ("Mariana Costa Sintética", CPF gerado por `syntheticCpf()` dos cenários e2e). Nenhum dado real, nenhum código do repo alterado (`git status` limpo; `node_modules` instalado é ignorado pelo git).

## Como recriar os estados neste repositório

Os screenshots binários e os scripts temporários da captura original não foram
commitados. Para recriar qualquer estado da tabela abaixo em um checkout limpo
com cofre sintético temporário:

1. Suba o servidor e a web apontando para um cofre temporário (os mesmos envs de
   `playwright.config.ts`: `PLUMA_VAULT_PATH`, `PLUMA_PORT`,
   `PLUMA_WEB_ORIGIN`, `PLUMA_DISABLE_OS_KEYRING=1`,
   `PLUMA_TELEMETRY_ENABLED=false`), ou rode o harness sintético do repositório
   com `PLUMA_E2E_SKIP_OCR=1 bun run test:e2e` (ou `playwright.config.ts` com
   `PLUMA_TEST_VAULT_PATH` em diretório temporário próprio).
2. Use os helpers sintéticos de `quality/e2e/helpers.ts` (`setupFirstAdmin`,
   `signInAsAdmin`) e `syntheticCpf()` de `tooling/ai-e2e/scenarios.ts` para
   inicializar o cofre e criar paciente/atendimento sintéticos; para avaliar
   densidade com histórico cheio, popule o cofre temporário via API ou
   `bun run seed:stress`.
3. Navegue pelas rotas listadas na tabela abaixo com Playwright (desktop
   1440×900, mobile 390×844 e dark mode) chamando `page.screenshot()`.

### Comandos históricos da captura original (fora do repositório)

A captura original de 2026-12-24 usou uma configuração e specs descartáveis
fora do checkout (`../playwright.capture.config.ts` e
`../capture/capture*.spec.ts`, não incluídos neste PR), registrados aqui apenas
como histórico:

```bash
# Referência histórica — requer ../playwright.capture.config.ts e specs externos
# que não existem em um checkout limpo deste repositório.
cd ~/workspace/pluma-ui-auditoria/repo && bun install --frozen-lockfile
NODE_PATH=$PWD/node_modules PLUMA_TEST_API_URL=http://127.0.0.1:18878 \
  bun ./node_modules/@playwright/test/cli.js test --config ../playwright.capture.config.ts capture.spec.ts
NODE_PATH=$PWD/node_modules PLUMA_TEST_API_URL=http://127.0.0.1:18878 \
  bun ./node_modules/@playwright/test/cli.js test --config ../playwright.capture.config.ts capture2 capture3
```

Na execução original, os specs ficaram em `~/workspace/pluma-ui-auditoria/capture/`
e a config em `~/workspace/pluma-ui-auditoria/playwright.capture.config.ts`
(reusando helpers de `quality/e2e/helpers.ts` e os mesmos envs do
`playwright.config.ts`: `PLUMA_DISABLE_OS_KEYRING=1`, telemetria desligada). Os
servidores foram encerrados ao fim de cada run pelo próprio Playwright (portas
18878/15174 livres no fim).

## Screenshots capturados

| Arquivo                                  | Estado                                                                          | Rota                                                          | Viewport |
| ---------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| `01-gate-inicial.png`                    | gate inicial (sem cofre) -> /                                                   | `/`                                                           | 1440x900 |
| `02-setup-criar-cofre.png`               | setup: criar cofre (formulário vazio)                                           | `/setup`                                                      | 1440x900 |
| `03-login.png`                           | login após setup (sessão bloqueada)                                             | `/login`                                                      | 1440x900 |
| `04-dashboard-vazio.png`                 | dashboard / Painel do dia (vazio)                                               | `/`                                                           | 1440x900 |
| `05-agenda.png`                          | agenda (visão padrão, vazia)                                                    | `/agenda`                                                     | 1440x900 |
| `06-agenda-semana.png`                   | agenda visão Semana                                                             | `/agenda?date=2026-12-24`                                     | 1440x900 |
| `07-pacientes-vazio.png`                 | pacientes (lista vazia / estado vazio)                                          | `/patients`                                                   | 1440x900 |
| `08-atendimentos.png`                    | atendimentos (vazio)                                                            | `/encounters`                                                 | 1440x900 |
| `09-biblioteca.png`                      | biblioteca                                                                      | `/library`                                                    | 1440x900 |
| `10-chat.png`                            | chat / assistente                                                               | `/chat`                                                       | 1440x900 |
| `11-pendencias.png`                      | pendências                                                                      | `/pending`                                                    | 1440x900 |
| `12-medcalc-hub.png`                     | MedCalc hub                                                                     | `/calculators`                                                | 1440x900 |
| `13-medcalc-calculadora.png`             | MedCalc calculadora: /calculators/about                                         | `/calculators/about`                                          | 1440x900 |
| `14-configuracoes.png`                   | configurações (topo)                                                            | `/settings`                                                   | 1440x900 |
| `15-configuracoes-meio.png`              | configurações (meio da página)                                                  | `/settings`                                                   | 1440x900 |
| `16-configuracoes-fim.png`               | configurações (fim da página)                                                   | `/settings`                                                   | 1440x900 |
| `17-auditoria.png`                       | auditoria                                                                       | `/audit`                                                      | 1440x900 |
| `18-cofre.png`                           | cofre / vault                                                                   | `/vault/patients`                                             | 1440x900 |
| `19-dashboard-volta.png`                 | dashboard (antes da palette)                                                    | `/`                                                           | 1440x900 |
| `20-command-palette.png`                 | command palette aberta (Ctrl+K)                                                 | `/`                                                           | 1440x900 |
| `21-modal-novo-paciente.png`             | modal/drawer novo paciente                                                      | `/patients`                                                   | 1440x900 |
| `22-prontuario-resumo.png`               | prontuário: aba Resumo (paciente novo)                                          | `/patients/:id`                                               | 1440x900 |
| `23-prontuario-linha.png`                | prontuário: aba Linha do tempo                                                  | `/patients/:id?tab=linha`                                     | 1440x900 |
| `24-prontuario-consulta.png`             | prontuário: aba Consulta                                                        | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `25-prontuario-receitas.png`             | prontuário: aba Receitas                                                        | `/patients/:id?tab=receitas`                                  | 1440x900 |
| `26-prontuario-exames.png`               | prontuário: aba Exames                                                          | `/patients/:id?tab=exames`                                    | 1440x900 |
| `27-prontuario-atestados.png`            | prontuário: aba Atestados                                                       | `/patients/:id?tab=atestados`                                 | 1440x900 |
| `28-prontuario-revisoes.png`             | prontuário: aba Revisões                                                        | `/patients/:id?tab=revisoes`                                  | 1440x900 |
| `29-consulta-iniciada.png`               | consulta: atendimento iniciado                                                  | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `30-consulta-scroll.png`                 | consulta: atendimento (scroll)                                                  | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `31-pacientes-com-paciente.png`          | pacientes (com 1 paciente)                                                      | `/patients`                                                   | 1440x900 |
| `32-dashboard-com-dados.png`             | dashboard (após criar paciente/atendimento)                                     | `/`                                                           | 1440x900 |
| `33-atendimentos-com-dados.png`          | atendimentos (após iniciar)                                                     | `/encounters`                                                 | 1440x900 |
| `34-carregamento.png`                    | carregamento forçado (API atrasada 2,5s)                                        | `/patients`                                                   | 1440x900 |
| `40-mobile-dashboard.png`                | mobile: dashboard                                                               | `/`                                                           | 390x844  |
| `41-mobile-agenda.png`                   | mobile: agenda                                                                  | `/agenda`                                                     | 390x844  |
| `42-mobile-pacientes.png`                | mobile: pacientes                                                               | `/patients`                                                   | 390x844  |
| `43-mobile-medcalc.png`                  | mobile: MedCalc hub                                                             | `/calculators`                                                | 390x844  |
| `44-mobile-configuracoes.png`            | mobile: configurações                                                           | `/settings`                                                   | 390x844  |
| `45-mobile-prontuario.png`               | mobile: prontuário resumo                                                       | `/patients/:id`                                               | 390x844  |
| `50-dark-dashboard.png`                  | dark mode: dashboard                                                            | `/`                                                           | 1440x900 |
| `51-dark-pacientes.png`                  | dark mode: pacientes                                                            | `/patients`                                                   | 1440x900 |
| `60-gate-cofre-trancado.png`             | gate: cofre local trancado (senha mestra)                                       | `/login`                                                      | 1440x900 |
| `60b-login-erro.png`                     | login com senha errada (estado de erro)                                         | `/login`                                                      | 1440x900 |
| `61-medcalc-calculadora-real.png`        | MedCalc calculadora /calculators/acute-appendicitis-risk?tool=appendicitis-risk | `/calculators/acute-appendicitis-risk?tool=appendicitis-risk` | 1440x900 |
| `62-medcalc-calculadora-scroll.png`      | MedCalc calculadora (scroll)                                                    | `/calculators/acute-appendicitis-risk?tool=appendicitis-risk` | 1440x900 |
| `63-medcalc-about.png`                   | MedCalc sobre                                                                   | `/calculators/about`                                          | 1440x900 |
| `64-agenda-dia.png`                      | agenda visão Dia                                                                | `/agenda?date=2026-12-24`                                     | 1440x900 |
| `64-agenda-semana.png`                   | agenda visão Semana                                                             | `/agenda?date=2026-12-24`                                     | 1440x900 |
| `64-agenda-mes.png`                      | agenda visão Mês                                                                | `/agenda?date=2026-12-24`                                     | 1440x900 |
| `65-agenda-novo-agendamento.png`         | agenda: novo agendamento (modal/drawer)                                         | `/agenda?date=2026-12-24`                                     | 1440x900 |
| `66-biblioteca-prompts.png`              | biblioteca: prompts/modelos                                                     | `/library/prompts`                                            | 1440x900 |
| `67-chat-lista.png`                      | chat: lista de conversas                                                        | `/chat/list`                                                  | 1440x900 |
| `68-configuracoes-lixeira.png`           | configurações: lixeira                                                          | `/settings/trash`                                             | 1440x900 |
| `69-pareamento.png`                      | pareamento de dispositivo                                                       | `/`                                                           | 1440x900 |
| `70-microfone.png`                       | microfone / captura móvel                                                       | `/microphone`                                                 | 1440x900 |
| `71-pacientes-busca-vazia.png`           | pacientes: busca sem resultado                                                  | `/patients`                                                   | 1440x900 |
| `72-menu-novo.png`                       | menu Novo aberto                                                                | `/`                                                           | 1440x900 |
| `73-command-palette-busca.png`           | command palette com busca 'paciente'                                            | `/`                                                           | 1440x900 |
| `74-consulta-retomada.png`               | consulta retomada (atendimento em andamento)                                    | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `75-sessao-bloqueada.png`                | sessão bloqueada (gate de desbloqueio)                                          | `/login`                                                      | 1440x900 |
| `80-prontuario-resumo-carregado.png`     | prontuário Resumo (carregado)                                                   | `/patients/:id`                                               | 1440x900 |
| `81-prontuario-linha-carregada.png`      | prontuário aba Linha do tempo (carregada)                                       | `/patients/:id?tab=linha`                                     | 1440x900 |
| `82-prontuario-consulta-carregada.png`   | prontuário aba Consulta (carregada)                                             | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `83-prontuario-receitas-carregadas.png`  | prontuário aba Receitas (carregada)                                             | `/patients/:id?tab=receitas`                                  | 1440x900 |
| `84-prontuario-exames-carregados.png`    | prontuário aba Exames (carregada)                                               | `/patients/:id?tab=exames`                                    | 1440x900 |
| `85-prontuario-atestados-carregados.png` | prontuário aba Atestados (carregada)                                            | `/patients/:id?tab=atestados`                                 | 1440x900 |
| `86-prontuario-revisoes-carregadas.png`  | prontuário aba Revisões (carregada)                                             | `/patients/:id?tab=revisoes`                                  | 1440x900 |
| `87-prontuario-cadastro.png`             | prontuário aba Cadastro (carregada)                                             | `/patients/:id?tab=cadastro`                                  | 1440x900 |
| `88-atendimento-iniciado.png`            | atendimento iniciado (formulário da consulta)                                   | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `89-atendimento-scroll.png`              | atendimento iniciado (scroll 800)                                               | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `90-atendimento-fim.png`                 | atendimento iniciado (fim da página)                                            | `/patients/:id?tab=consulta`                                  | 1440x900 |
| `91-omni-aberto.png`                     | Omni aberto no prontuário                                                       | `/patients/:id?tab=consulta`                                  | 1440x900 |

## Observações de captura (relevantes para a auditoria)

- **Carregamento**: `34-carregamento.png` (reload com API atrasada 2,5s) é uma **página branca vazia** — sem skeleton nem spinner no carregamento inicial. Já as abas do prontuário mostram spinner com texto "Carregando seção do prontuário..." (`24–28`, capturados durante o lazy-load da seção; as versões carregadas são `80–87`). Ou seja: não há skeleton; há branco total no boot e spinner+texto nas seções.
- **13-medcalc-calculadora.png** na verdade é `/calculators/about` (primeiro link do hub); a calculadora de verdade é `61/62` (acute-appendicitis-risk).
- **69-pareamento.png**: `/pairing` redirecionou para `/` já logado — estado de pareamento não alcançado por essa rota.
- **01-gate-inicial.png** e **02-setup-criar-cofre.png** são a mesma tela: sem cofre, `/` cai no setup. O gate de cofre trancado (após restart do servidor) é `60-gate-cofre-trancado.png`; sessão bloqueada é `75`.
- A tela de **chave de recuperação** do setup não foi fotografada de propósito (não registrar chave, mesmo sintética).
- Estados majoritariamente **vazios** (1 paciente, 1 atendimento iniciado, agenda sem horários): densidade com dados sintéticos realistas de uso (lista cheia, timeline longa, muitos documentos) não está representada — exigiria seed maior via API em cofre temporário.

## Estados NÃO alcançados

- **Pareamento** (`/pairing` redireciona logado) e **captura móvel** (`/capture/:encounterId`, exige fluxo de QR/dispositivo).
- **Impressão** (`/print/prescriptions/:id`, exam-requests, certificates, summary): exige documento emitido/assinado; não emiti nenhum.
- **Chat com conversa/IA respondendo, transcrição ativa, propostas de IA**: sem provedor de IA configurado no ambiente sintético; capturado só o estado inicial (`10`, `67`).
- **Assinatura digital / VIDaaS / SERPRO, backup/restauração, importação de PDF**: fluxos que pedem credencial, arquivo ou confirmação destrutiva; não executados.
- **Erros de rede/servidor** além do login errado (`60b`): não forçados.
- **Android/Electron**: só web (Electron renderiza a mesma web; Android é cliente separado, fora deste run).
