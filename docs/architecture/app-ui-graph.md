# Pluma Health — App Navigation, Button & Action Graph

This document is the canonical UI topology and button-to-effect map for `apps/desktop`, `apps/web`,
`apps/android`, `packages/medcalc-ui`, `packages/ui`, and their backing endpoints in `apps/server`.
Use it before adding or modifying screens, buttons, modals, shortcuts, or routes so
navigation, permissions, drafts, and safety gates stay consistent.

## 1. Root Gates, Layouts & Route Topology

```mermaid
flowchart TD
  Entry["Electron Window / Browser URL"] --> AppRoot["AppRoot (router.tsx)"]

  AppRoot -->|"/capture/$encounterId?captureToken=..."| MobileSolo["MobileCapturePage\n(standalone, token-scoped WS)"]
  AppRoot -->|"/vault/* (except /vault/settings)"| NativeLayout["NativeVaultLayout\n(isolated vault & session gate)"]
  AppRoot -->|"all other routes (including /calculators/*)"| RootLayout["RootLayout"]

  RootLayout --> VaultGate{"VaultAccessGate\nGET /api/vault/status + WS monitor"}
  VaultGate -->|"offline / error / 423 / server closed"| ReconnectGate["Gate: Conexão protegida interrompida\n[Reconectar]"]
  VaultGate -->|"uninitialized"| Onboard["VaultOnboardingForm\nPOST /api/vault/create"]
  Onboard --> RecoveryReceipt["RecoveryKeyReceiptPanel\n[Copiar] [Exportar .txt] [Imprimir] [Concluir]"]
  VaultGate -->|"locked"| Unlock["VaultUnlockForm\nPOST /api/vault/unlock | /unlock/os | /unlock/recovery"]
  VaultGate -->|"restoring"| RestoringGate["Gate: Restaurando o cofre"]
  VaultGate -->|"unlocked"| SessionGate{"SessionLayout\nGET /api/session"}

  SessionGate -->|"unauthenticated -> /login"| PublicRoutes["Public Auth Routes:\n/login · /setup · /pairing"]
  SessionGate -->|"authenticated"| WsProv["WebSocketProvider (WS /ws)"]
  WsProv -->|"/calculators/*"| MedCalcLayout["MedCalcLayout\n[Voltar ao prontuário] [Buscar]"]
  WsProv -->|"/print/*"| PrintLayout["PrintLayout\n[Voltar ao prontuário]"]
  WsProv -->|"all other routes"| AppShell["AppShell (Sidebar + Top Header + Outlet)"]

  AppShell --> Dash["/ (DashboardPage)"]
  AppShell --> Agenda["/agenda (AgendaPage · Lista/Dia/Semana/Mês)"]
  AppShell --> Encounters["/encounters (EncountersPage)"]
  AppShell --> Patients["/patients (PatientsPage · Gaveta + Grupos)"]
  AppShell --> PatientDetail["/patients/$patientId?tab=... (PatientDetailPage)"]
  AppShell --> Assistant["/chat & /chat/list (AssistantPage · clinical:write)"]
  AppShell --> Mic["/microphone (MicrophoneModePage · clinical:write)"]
  AppShell --> Library["/library?section= (LibraryHubPage)"]
  AppShell --> Pending["/pending (PendingPage)"]
  MedCalcLayout --> CalcHub["/calculators (MedCalcHubPage)"]
  MedCalcLayout --> CalcDetail["/calculators/$calculatorId (MedCalcCalculatorPage)"]
  MedCalcLayout --> CalcAbout["/calculators/about (MedCalcAboutPage)"]
  AppShell --> Audit["/audit (AuditPage · admin)"]
  AppShell --> Settings["/settings & /settings/trash (SettingsPage · sub-nav)"]
  AppShell --> MobileAuth["/capture/$encounterId (session-auth capture)"]
  PrintLayout --> PrintRoutes["/print/* (PrintPage)"]
  AppShell --> NotFound["/* (NotFoundPage · pt-BR)"]

  NativeLayout --> NativePatients["/vault/patients (NativePatientsPage)"]
  NativeLayout --> NativePatient["/vault/patients/$patientId (NativePatientPage)"]
  NativeLayout --> NativeNotFound["/vault/* (NativeNotFoundPage · pt-BR)"]
```

## 2. Patient Chart & Encounter Graph (`/patients/$patientId`)

```mermaid
flowchart LR
  Header["Sticky PatientHeader"]
  Header -->|"[Voltar ao painel e agenda]"| Dash["/"]
  Header -->|"[Atender / Retomar]\nPOST /api/consultations/start"| TabConsulta["?tab=consulta"]
  Header -->|"••• Mais ações: [Agendar consulta]"| AgendaNew["/agenda?new=1&patientId=:id"]
  Header -->|"••• Mais ações: [Agendar retorno]"| ReturnDlg["ReturnAppointmentDialog\nPOST /api/appointments"]
  Header -->|"[Omni] ou Ctrl+K"| OmniDlg["OmniDialog (local parser)"]
  Header -->|"••• Mais ações: [Exportar]"| ExportDlg["ExportPatientDialog\nPOST /api/exports/patients/:id/{chart,bundle}"]
  Header -->|"••• Mais ações: [Imprimir/PDF]"| PrintSummary["/print/patients/:id/summary (_blank)"]
  Header -->|"[Adicionar segurança]"| SafetyQuick["SafetyQuickAdd\nPOST /api/patient-safety"]

  OmniDlg -->|"pa ... / fr ..."| ApiVitals["POST /api/vital-signs"]
  OmniDlg -->|"alergia / alerta / problema / medicamento"| ApiSafety["POST /api/patient-safety"]
  OmniDlg -->|"retorno em N dias"| ApiAppt["POST /api/appointments"]
  OmniDlg -.->|"med / exames / atestado (BLOCKED)"| Refused["Recusado: exige revisão estruturada"]

  Tabs["8 Tabs (?tab=...)"] --> TabResumo["resumo\nVisão geral · Segurança · Resultados · Próximos passos · Histórico · Cadastro"]
  Tabs --> TabLinha["linha\nTimeline cronológica filtrável"]
  Tabs --> TabConsulta
  Tabs --> TabReceitas["receitas\nPrescriptionPanel -> EmissionReviewDialog"]
  Tabs --> TabExames["exames\nLabs + ExamRequestPanel + PatientDocumentsPanel"]
  Tabs --> TabAtestados["atestados\nCertificatePanel -> EmissionReviewDialog"]
  Tabs --> TabRevisoes["revisoes\nPatientRevisionPanel (diffs append-only)"]
  Tabs --> TabCadastro["cadastro\nPatientEditPanel (PATCH /api/patients/:id)"]

  TabConsulta -->|"Sem ativa"| ClosedEnc["ClosedEncounterWorkspace\n[Iniciar atendimento] · [Reabrir com auditoria]"]
  TabConsulta -->|"Ativa (in_progress)"| LiveEnc["ActiveEncounterWorkspace\nWS /ws/encounters/:id"]

  LiveEnc --> NoteEd["ConsultationPanel + ClinicalEditor (Yjs + Tiptap)\n[Modelos] [Toolbar + Ditado + SOAP] [Salvar] [Descartar]"]
  LiveEnc --> Audio["DesktopAudioBar\n[Gravar] [Conectar celular (QR)] [Opções de gravação]"]
  LiveEnc --> Transcripts["EncounterTranscripts\n[Abrir captura] [Falante]"]
  LiveEnc --> AiSide["EncounterAiSidebar (abre por Revisar propostas ou Propostas IA)\n[Scribe] [Escores] [Prescrições]"]
  LiveEnc --> Conducts["Condutas vinculadas\nLabs · Sinais · Receitas · Exames · Atestados"]
  LiveEnc --> CompleteBar["Concluir atendimento\n[Revisar e concluir] -> [Confirmar conclusão]"]

  Audio -->|"Microfone desta consulta"| MobileCapture["MobileCapturePage\n/capture/:id?captureToken=... · 16 kHz PCM + Yjs"]
  Audio -->|"Conectar ao servidor da clínica"| Pairing["/pairing#connect=... · confirmação e login"]
  AiSide -->|"Score card"| ScoreDrawer["EmbeddedScoreCard\n[+ Inserir na evolução] · [Abrir calculadora completa]"]
  AiSide -->|"Rx card"| RxApprove["RxProposalCard\npreview -> approve (blocked if blocking alert)"]
```

## 3. Complete Route Table (`apps/web/src/router.tsx`)

| Route | Auth / Gate | Component & File | Purpose / Redirect |
| --- | --- | --- | --- |
| `/` | Vault + Session | `DashboardPage` (`apps/web/src/features/dashboard-page.tsx`) | Today's agenda only (next appointment + today's queue), appointment scheduling/rescheduling/linking. Patient search lives in Ctrl+K / `/patients`; connection state lives in the header status dot |
| `/agenda` | Vault + Session | `AgendaPage` (`apps/web/src/features/agenda-page.tsx`) | Multi-day agenda, single view selector (`Lista` default | `Dia` | `Semana` | `Mês`, `?date=YYYY-MM-DD&status=...&new=1`); `Lista` shows upcoming appointments, or that day's when `?date=` is present. Smart 15-min slot suggestions, conflict warnings, waitlist drawer |
| `/encounters` | Vault + Session | `EncountersPage` (`apps/web/src/features/encounters/encounters-page.tsx`) | Global encounters list by month, status, accent-insensitive search, quick creation (`?new=1`), rename, soft-delete trash/restore |
| `/library` | Vault + Session | `LibraryHubPage` (`apps/web/src/features/library/library-hub-page.tsx`) | Clinical Library tabs in the URL (`?section=templates|protocols|letterheads|prompts|memories|knowledge`, landing on Modelos, no overview): Document Templates (26+ built-in + custom, favorites/default), Saved Prompts, Assistant Memories, Knowledge Base (local BM25), Letterheads. Rx protocols are available for standalone consultation and in the patient chart's `Receitas` tab (`Biblioteca de prescrições`) |
| `/library/prompts` | Vault + Session | redirect | Legacy deep link; redirects to `/library?section=prompts` (prompts have one home) |
| `/chat` | Vault + Session + `clinical:write` | `AssistantPage` (`apps/web/src/features/assistant/assistant-page.tsx`) | Conversational Clinical Assistant (`?threadId&promptId&patientId&consultationId&new=1`), cancelable SSE streaming, local citations, mandatory Cloud ZDR de-identification |
| `/chat/list` | Vault + Session + `clinical:write` | `AssistantHistoryPage` (`apps/web/src/features/assistant/assistant-page.tsx`) | Searchable list of clinician's encrypted assistant conversations, rename, trash, and restore |
| `/pending?patientId=...` | Vault + Session | `PendingPage` (`apps/web/src/features/pending/pending-page.tsx`) | Operational pending center (`Minhas`, `Minha área`, `Todas`), manual & automatic items, optional exact patient scope, status transitions, trash/restore |
| `/login` | Vault unlocked (public) | `LoginPage` (`apps/web/src/features/auth-pages.tsx`) | Profile selector (localhost) or identifier+password (LAN), PIN or password sign-in |
| `/setup` | Vault unlocked (public) | `SetupPage` (`apps/web/src/features/auth-pages.tsx`) | First clinical administrator creation when vault is open with no users |
| `/pairing` | Vault unlocked (public) | `PairingPage` (`apps/web/src/features/auth-pages.tsx`) | Consume one-time LAN/Tailscale device pairing token |
| `/patients` | Vault + Session | `PatientsPage` (`apps/web/src/features/patients-page.tsx`) | Patient directory with drawer registration (`?new=1`), duplicate warning, groups, completeness filters, soft-archive with undo |
| `/patients/$patientId` | Vault + Session | `PatientDetailPage` (`apps/web/src/features/patient-detail/index.tsx`) | Full longitudinal chart + 8 tabs (`?tab=resumo\|linha\|consulta\|receitas\|exames\|atestados\|revisoes\|cadastro&encounterId&capture&info&review`), multi-document encounter workspace, extended profile & confirmed plaintext case-summary export with local de-identification |
| `/calculators` | Vault + Session | `MedCalcHubPage` (`apps/web/src/features/medcalc/medcalc-hub-page.tsx`) | MedCalc Hub catalog with search (`?q`), category, intent, and view (`all\|favorites\|recent`) |
| `/calculators/about` | Vault + Session | `MedCalcAboutPage` (`apps/web/src/features/medcalc/medcalc-about-page.tsx`) | Determinism, native Lean server execution in Pluma Health Desktop, and browser preference privacy info |
| `/calculators/$calculatorId` | Vault + Session | `MedCalcCalculatorPage` (`apps/web/src/features/medcalc/medcalc-calculator-page.tsx`) | Lazy-loaded calculator or multi-tool suite (`?tool=...`) evaluated via `/api/medcalc/*` + documentation + quick search |
| `/calculator/$id` | Redirect | `legacyCalculatorRoute` (`apps/web/src/router.tsx`) | Redirects (`replace: true`) to `/calculators/$calculatorId` preserving search/hash/state |
| `/audit` | Vault + Session + `audit:read` | `AuditPage` (`apps/web/src/features/audit-page.tsx`) | Server-side paginated and searchable operational audit events (`GET /api/audit-events` with `search`, `entityType`, `excludeReads`, `from`, `cursor`) + cursor `Carregar mais` + formula-safe CSV export (`GET /api/audit-events/export.csv`, admin only) |
| `/settings` | Vault + Session + `settings:read` | `SettingsPage` (`apps/web/src/features/settings-page.tsx`) | Dois mundos com sub-navegação (`?section=...`): **Perfil e agenda** — `general` (perfil/PIN/senha, aparência, editor, Google Agenda, diagnóstico de assinatura e validade do certificado local), `access` (endereços HTTPS, teste de conexão, QR e configuração do Tailscale Serve), `schedule` (agenda/bloqueios/feriados/locais), `services`, `notifications`, `trash`; **Administração** (só `settings:manage`, exceto `ai`, que exige `clinical:write` — o mesmo gate das rotas `/api/settings/ai` no servidor) — `vault` (segurança do cofre), `data` (backups/restore, delta), `team` (usuários, pareamento), `telemetry`, `resources`, `ai` (funções de IA), `integrations` (chaves de API/MCP), `documents` (cabeçalho de documentos). Sem `settings:manage`, uma seção de Administração mostra um aviso de acesso restrito (exceto `ai`, aberta a quem tem `clinical:write`). |
| `/settings/trash` | Vault + Session + `settings:read` | `SettingsPage` (`apps/web/src/features/settings-page.tsx`) | Direct URL for auditable organization trash and restoration |
| `/capture/$encounterId` | `captureToken` OR Session | `MobileCapturePage` (`apps/web/src/features/mobile-capture/mobile-capture-page.tsx`) | Phone/tab 16 kHz PCM audio capture, collaborative Yjs quick notes, live transcript |
| `/print/prescriptions/$id` | Vault + Session | `PrintPage kind="prescription"` (`apps/web/src/features/print-page.tsx`) | Print/PDF layout for a prescription |
| `/print/exam-requests/$id` | Vault + Session | `PrintPage kind="examRequest"` (`apps/web/src/features/print-page.tsx`) | Print/PDF layout for an exam request |
| `/print/certificates/$id` | Vault + Session | `PrintPage kind="certificate"` (`apps/web/src/features/print-page.tsx`) | Print/PDF layout for a medical certificate |
| `/print/patients/$id/summary` | Vault + Session | `PrintPage kind="chartSummary"` (`apps/web/src/features/print-page.tsx`) | Print/PDF layout for clinical summary + active safety entries |
| `/vault` | Redirect | `nativeIndexRoute` (`apps/web/src/router.tsx`) | Redirects to `/vault/patients` |
| `/vault/patients` | `NativeVaultLayout` | `NativePatientsPage` (`apps/web/src/features/native-vault/patients.tsx`) | Isolated native-vault patient search & registration validation workspace |
| `/vault/patients/$patientId` | `NativeVaultLayout` | `NativePatientPage` (`apps/web/src/features/native-vault/patients.tsx`) | Isolated native-vault demographics correction with mandatory reason & optimistic revision |
| `/vault/settings` | Redirect | `nativeSettingsRoute` (`apps/web/src/router.tsx`) | Redirects to `/settings` |
| `/*` & `/vault/*` (unmatched) | Route not-found fallback | `NotFoundPage` / `NativeNotFoundPage` (`apps/web/src/router.tsx`) | Brazilian Portuguese 404 screen with return links (`/` / `/patients` or `/vault/patients` / `/`) |

## 4. What the Omni Button Does (`OmniDialog` & `parseOmniInput`)

- **Location & trigger**: Sticky `PatientHeader` button **Omni** (`apps/web/src/features/patient-detail/patient-header.tsx`) or **`Ctrl+K` / `Cmd+K`** while on `/patients/$patientId`.
- **Availability**: Only shown to roles with `clinical:write` (`admin`, `clinician`) and enabled only when `safetyState === "ready"`.
- **Architecture**: **100% local deterministic regex parser** (`apps/web/src/lib/omni-input.ts`) with zero AI calls and mandatory visual preview (`OmniPreview` in `apps/web/src/features/patient-detail/omni-dialog.tsx`) showing patient identity before explicit confirmation (**Confirmar criação**).

| Command syntax | Parsed type | API call & side effects | Notes / gotchas |
| --- | --- | --- | --- |
| `pa 120/80 [fc 78] [fr 16] [sat\|spo2 98] [peso 82] [altura 176] [temp 36.8]` or `fr 16 ...` | `vitals` | `POST /api/vital-signs` (idempotent `requestId`, auto-links `consultationId` if an `in_progress` encounter exists) | Starts with `pa ` or `fr `. Every supplied field must occur once and have a valid value. Respiratory rate accepts integers from 4 to 120 irpm. Saturation accepts decimals. Sets `notes: "Criado pelo Omni local."`. |
| `alergia <nome> [detalhes...]` ou `alergia <nome>: <detalhes>` | `safety` (`allergy`) | `POST /api/patient-safety` (`status: "active"`) | Explicit separator (`:`, ` - `, ` — `) splits multi-word `label` and `details`; otherwise first token is `label` and remainder is `details`. |
| `alerta <texto>` ou `alerta <título>: <detalhes>` | `safety` (`alert`) | `POST /api/patient-safety` (`status: "active"`) | Keeps the full phrase as `label` unless an explicit separator (`:`, ` - `, ` — `) splits `label` and `details`. |
| `problema <nome...> [ativo\|ativa\|resolvido\|resolvida\|resolved]` | `safety` (`problem`) | `POST /api/patient-safety` (`status: "active" \| "resolved"`) | Strips status keyword from label; `details: ""`. |
| `medicamento <nome> [detalhes...]` or `medicacao <nome> [detalhes...]` | `safety` (`medication`) | `POST /api/patient-safety` (`status: "active"`) | Records longitudinal medication in use (not a prescription). |
| `retorno em <N> dia(s)` | `returnVisit` | `POST /api/appointments` (`durationMinutes: 30`, 09:00 local time `N` days ahead) | Links current `patientId` & `patientName`; sets `notes: "Criado pelo Omni local."`. |
| `med ...`, `exames ...`, `atestado ...` | **Rejected** | None (`Confirmar criação` disabled) | Intentionally blocked: *"Receitas, exames e atestados exigem revisão estruturada. Use a área do atendimento."* |

On commit, `OmniDialog` invalidates `patientSafety`, `vitalSigns`, `dashboard`, and `appointments` queries and closes.

## 5. Complete Button & Control Catalog by Screen

### 5.1 Vault Access Gates (`vault-access-gate.tsx`, `native-vault/access-form.tsx`)

| Button / Control | File | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| `Reconectar` | `vault-access-gate.tsx` | Offline, frozen, or vault status error | Clears `frozen`, refetches `GET /api/vault/status` and `GET /api/session` |
| `Criar cofre e gerar chave de recuperação` | `native-vault/access-form.tsx` | `state === "uninitialized"` | `POST /api/vault/create` → opens `RecoveryKeyReceiptPanel` |
| `Copiar chave` | `native-vault/access-form.tsx` | `RecoveryKeyReceiptPanel` | Copies 256-bit recovery key to clipboard |
| `Exportar (.txt)` | `native-vault/access-form.tsx` | `RecoveryKeyReceiptPanel` | Downloads `pluma-health-chave-recuperacao.txt` locally |
| `Imprimir` | `native-vault/access-form.tsx` | `RecoveryKeyReceiptPanel` | `window.print()` |
| `Concluir e abrir prontuário` | `native-vault/access-form.tsx` | Checkbox confirmed | Dismisses receipt, invalidates vault/session/profiles queries |
| `Desbloquear com cofre do sistema` | `native-vault/access-form.tsx` | `locked && osKeyring && manuallyLocked` | `POST /api/vault/unlock/os` (auto-runs on mount if not manually locked) |
| `Abrir cofre` | `native-vault/access-form.tsx` | `locked`, mode `"master"` | `POST /api/vault/unlock` with master password |
| `Recuperar acesso com chave de recuperação` / `Usar senha mestra` | `native-vault/access-form.tsx` | `locked` | Switches between master password and recovery key forms |
| `Recuperar cofre e redefinir senha mestra` | `native-vault/access-form.tsx` | `locked`, mode `"recovery"` | `POST /api/vault/unlock/recovery` |

### 5.2 Public Auth Pages (`auth-pages.tsx`)

| Button / Control | Route | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| `Cadastrar perfil clínico administrador` | `/login` | `needsSetup === true` | Navigates to `/setup` |
| Profile radio cards | `/login` | Localhost selector & >1 profile | Selects profile; defaults to PIN if `hasPin && !pinLocked` |
| `Desbloquear sessão` | `/login` | PIN mode | `POST /api/auth/sign-in/pin` → navigates to `/` |
| `Entrar` | `/login` | Password mode or LAN mode | `POST /api/auth/sign-in/password` → navigates to `/` |
| `Entrar com Google` | Browser login surfaces | Optional configured OIDC, unlocked vault | GET `/api/auth/google/start` → provider → `/api/auth/google/callback`; only prelinked user subjects |
| `Usar senha` / `Usar PIN rápido` | `/login` | Profile has active PIN | Toggles auth method between PIN and password |
| `Pareamento LAN/Tailscale` | `/login` | Always on `/login` | Navigates to `/pairing` |
| `Criar administrador` | `/setup` | Valid password & PIN | `POST /api/setup/admin` → `POST /api/auth/sign-in/password` → `/` |
| `Validar token` | `/pairing` | Token length >= 24 | `POST /api/pairing-tokens/consume` → reveals `Selecionar perfil` (`/login`) |

### 5.3 App Shell, Sidebar, Command Palette & Top Header (`app-shell.tsx`, `command-palette.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `+ Novo` quick-create dropdown | Permissions per target (`clinical:write` / `patients:write` / `schedule:write`) | Opens `/encounters?new=1`, `/patients?new=1`, or `/agenda?new=1` |
| `Ctrl+K` / `Cmd+K`, `Ctrl+Shift+K` and header `Buscar` icon button | Clinical shell & MedCalc | `Ctrl+Shift+K` always opens global `CommandPalette` (even inside a chart); `Ctrl+K` opens global palette everywhere except inside calculators or charts when `clinical:write` holds (so `viewer`/`reception` keep global search). Navigation and search results obey role permissions (`reception` sees only `/`, `/agenda`, `/patients`, and own profile in `/settings?section=general`). |
| Sidebar and mobile drawer | Shared permission-filtered navigation groups | Painel, Agenda, Atendimentos, Pacientes, Assistente Clínico, Microfone, Biblioteca, MedCalc, Pendências, Auditoria and Configurações. Navigation closes the mobile drawer. The command palette shares the same page permissions. |
| Native sidebar links: `Pacientes` (`/vault/patients`), `Calculadoras` (`/calculators`), `Cofre` (`/vault/settings` → `/settings`), `Painel clínico` (`/`) | Native vault shell | Client-side route navigation |
| `Dispositivos` in the header | Clinical shell | Shows the connection, recording, session and vault status. Allows reconnecting, opening the pairing QR, following the linked encounter or entering microphone mode. |
| `Assistente Clínico` | Clinical shell + `clinical:write` | Sidebar, drawer or `Ctrl+K` opens `/chat`. Provider status is in `Preparar IA` (`/settings?section=ai`). |
| `Avisos` (`AlertsPopover`) bell button | Clinical shell | Lists unread/recent alerts, marks single or all read (`clinical:write`), plays optional opt-in Web Audio chime, links to `/settings?section=notifications` |
| User profile menu (sidebar footer) | Clinical & native shell | Switches theme (`Claro`/`Escuro`/`Sistema`), toggles performance mode, opens help, locks session, or locks vault (`settings:manage`) |
| `Abrir navegação` / `Fechar navegação` | Viewport `< md` | Opens / closes `MobileNavigation` dialog |
| `ThemeToggle` (`Claro` / `Escuro` / `Sistema`) | Clinical shell (`xl`+) | Updates color scheme in `ThemeProvider` / browser storage |
| `Ajuda` (`?` icon) → `Fechar` | Clinical shell (auto-opens once per browser) | Opens / closes `HelpDialog` (`Ctrl+Shift+K`, `Alt+N` Consulta, `Alt+P` Receitas, `Alt+E` Exames, `Alt+A` Atestados, macros, workflow, privacy) |
| `Bloquear sessão` (`Ctrl+L` / `Cmd+L`, or inactivity timeout) | All authenticated users | Clears private client state, `POST /api/auth/lock-session`, navigates to `/login` (vault stays unlocked) |
| `Trancar cofre` | `settings:manage` (`admin`) | Clears private client state, `POST /api/vault/lock` (closes SQLite, zeros VMK, cancels active assistant streams) |

### 5.4 Dashboard (`/`, `dashboard-page.tsx`) & Agenda (`/agenda`, `agenda-page.tsx`, `agenda/appointment-editor.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `Buscar paciente` (`/`) | All roles | Navigates to `/patients`. Dashboard also displays an inline non-blocking banner when WebSocket is reconnecting/offline, a compact `worklist` summary strip deep-linking to `/encounters`, `/pending`, and `/agenda` (only when `records:read` and any count > 0; omitted for `reception`), and keyboard-focusable queue/agenda rows (`Enter` navigates without hijacking inputs). |
| `Ver agenda completa` (`/`) / `Voltar ao painel do dia` (`/agenda`) | All roles | Switches between today's dashboard and multi-day `/agenda` |
| `Lista` / `Dia` / `Semana` / `Mês` (seletor único, `Lista` padrão) / `Status` (`/agenda`) | All roles | Switches the agenda view; `Dia`/`Semana`/`Mês` navigate by period (`Data` + `Hoje`); `Lista` shows upcoming appointments, or the `?date=` day with `Ver próximos` to clear it. Updates `/agenda` search params. Agenda and dashboard queries pass the browser's local day boundaries as UTC instants. The end boundary is exclusive. |
| `Atender` / `Retomar` (agenda row) | `clinical:write` & linked `patientId` & `scheduled\|in_progress` | `POST /api/consultations/start`, prefetches patient & safety → `/patients/$patientId?tab=consulta` |
| `Vincular paciente` / `Remarcar` (agenda row) → `Salvar alteração` / `Cancelar` | `clinical:write` (`!patientId` or `scheduled`) | Opens inline `AppointmentEditor` (`PATCH /api/appointments/:id`) to link a registered patient and/or change date, duration, reason, notes |
| `Faltou` / `Cancelar` (agenda row) | `clinical:write` & `scheduled` | Opens inline reason form (`>= 3 chars`): `Confirmar` → `PATCH /api/appointments/:id` (`no_show` / `cancelled`); `Voltar` closes |
| `Desfazer status` (agenda row) | `clinical:write` & `cancelled\|no_show` | `PATCH /api/appointments/:id` (`status: "scheduled"`) |
| Patient autocomplete options (`Novo horário`) | `clinical:write`, query >= 2 chars | `POST /api/patients/search` → binds selected patient |
| `Agendar` | `clinical:write` & patient bound | `POST /api/appointments` (idempotent `requestId`), invalidates `dashboard` and `appointments` |
| `Anterior` / `Próxima` (`/agenda`) | Offset pagination (30/page) | Paginates `GET /api/appointments` |
| Google Calendar busy block / conflict marker | All roles with schedule access | `GET /api/schedule/blocks` provides read-only busy intervals in list and calendar views. Editors use `POST /api/schedule/conflicts` before submitting an appointment. |
| `Tentar novamente` | Dashboard or agenda error | Refetches failed query |

### 5.5 Patients Page (`/patients`, `patients-page.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `Abrir <paciente>` (duplicate warning) | `patients:write` & matching CPF or name+DOB | Navigates to existing `/patients/$patientId` |
| `Criar e abrir prontuário` | `patients:write`, valid CPF, no duplicates | `POST /api/patients` → navigates to `/patients/$patientId` |
| Patient list row | All roles | Navigates to `/patients/$patientId` |
| `Anterior` / `Próxima` | Offset pagination (25/page) | Updates offset and queries `POST /api/patients/search` |
| `Tentar novamente` | Query error | Refetches patient list |

### 5.6 Patient Detail Header & Tabs (`/patients/$patientId`, `patient-detail/*`)

#### Sticky `PatientHeader` (`patient-header.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `Voltar ao painel e agenda` | All roles | Navigates to `/` |
| `Atender` / `Retomar` | `clinical:write` | `POST /api/consultations/start` (`appointmentId: null`) → `?tab=consulta` |
| `Omni` (`Ctrl+K`) | `clinical:write` & `safetyState === "ready"` | Opens `OmniDialog` (Section 4): `Confirmar criação` / `Cancelar` / `Fechar Omni` |
| `••• Mais ações` → `Agendar consulta` | `clinical:write`, no prior consultation | Navigates to `/agenda?new=1&patientId=:id` |
| `••• Mais ações` → `Agendar retorno` | `clinical:write` | Opens `ReturnAppointmentDialog`: `Confirmar retorno` (`POST /api/appointments`) / `Cancelar`; success shows `Ver agenda.` (`/agenda?date=YYYY-MM-DD`) |
| `••• Mais ações` → `Exportar` | `clinical:write && records:read` | Opens `ExportPatientDialog`: chooses recipient (`patient`/`referral`/`legal_archive`, plus `internal_full` if `audit:read`) and format (`bundle` ZIP with `prontuario.json`, `prontuario.html`, `manifest.json`, and signed PDF/`.p7s`, or `json`), requires purpose (>= 5 chars), checkbox, and `EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA` → `POST /api/exports/patients/:id/{bundle,chart}`. |
| `••• Mais ações` → `Imprimir/PDF` | All roles | Opens `/print/patients/$patientId/summary` in new tab (`_blank`) |
| `Receitas` tab (`Alt+P`) | All roles (write needs `clinical:write`) | Receives prescriptions; the header no longer has an `Emitir receita` button. |
| `Adicionar segurança` → `Salvar` / `Cancelar` | `clinical:write` & `safetyState === "ready"` | Patient header opens `SafetyQuickAdd` with the patient's name and CPF. Saving calls `POST /api/patient-safety`. |
| 8 Tab buttons (`Resumo`, `Linha do tempo`, `Consulta`, `Receitas`, `Exames`, `Atestados`, `Revisões`, `Cadastro`) | All roles | Updates `?tab=...` (`replace: true`), supports Arrow/Home/End keys |

#### Tab `resumo` (`patient-overview.tsx`)

The eight chart tabs use a wrapping responsive navigation with keyboard selection; lengthy noncritical safety lists can be expanded in place without hiding allergies or alerts. Exam sections and document histories have direct links, including cross-tab links from the overview; editing an emitted document returns focus to its editor. Revision selection is searchable and distinguishes unavailable data from empty history. The default tab is a read-first, responsive overview with internal keyboard-accessible section links (collapsed on narrow screens). Summary, follow-up and vital measurements occupy the first block; safety, results, encounters, documents and registration follow. The existing summary, safety, vitals, and lab editors are available in keyboard-accessible disclosures and retain their drafts while collapsed. Recent encounters open their exact record; document previews use existing print/download routes. The latest non-missing vital measurements retain individual timestamps, and laboratory previews preserve distinct analytes and units (including ambiguous same-day readings). Next steps use patient-filtered scheduled appointments and explicitly open pending items, show the last completed plan as recorded, and permit creating a patient-linked task or navigating to the filtered pending center; an exam request is not presumed pending merely because it exists. Data failures are displayed per section, never as empty records. The clinician-recorded summary remains authoritative. On Web and Android, clinicians can request an AI overview explicitly. The model may choose source slots, not write clinical assertions. The server supplies the selected excerpts alongside their exact record revisions, with separate read-only follow-ups from current, non-conflicted exam occurrences and care-plan rows. Status and deadlines are taken from those records; the overview creates no tasks, orders or clinical entries. Opening a citation reads `GET /api/revisions` and shows only the revision matching the patient, entity and source head, or an unavailable state. The server rechecks the chart and the active consultation’s AI preference before returning a result. After first use, `GET /api/assistant/patients/:id/overview-version` allows both clients to detect source changes without another model call; an outdated summary stays hidden until explicitly regenerated. The UI preserves draft and saved-record state separately, including retry without changing entered measurements. Graphs are available on demand for comparable numeric measurements across dates; no imputation or reference-range classification is performed.

The controls below are available after opening the corresponding disclosure.

| Button / Control | Component | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| CID search result buttons | `ClinicalSummaryPanel` | `clinical:write`, query >= 2 chars | `POST /api/clinical-references/cid/search` → appends `CODE — description` to `Problemas ativos` |
| `Salvar resumo` | `ClinicalSummaryPanel` | `clinical:write` | `PATCH /api/patients/:id/clinical-summary` |
| `Salvar sinais` | `VitalsPanel` | `clinical:write`, >= 1 field, valid FR (4–120) | `POST /api/vital-signs` |
| `Adicionar à segurança` / `Salvar edição` / `Cancelar edição` | `SafetyEntriesPanel` | `clinical:write` | `POST /api/patient-safety` or `PATCH /api/patient-safety/:id` |
| `Editar` / `Resolver` / `Reativar` → `Confirmar alteração` / `Cancelar` | `SafetyEntriesPanel` | `clinical:write` (status change needs reason >= 5 chars) | Edits entry or toggles `active` ↔ `resolved` via `PATCH /api/patient-safety/:id` |
| Analyte presets including indexed TFGe, absolute TFG and creatinine clearance | `LabsPanel` | `clinical:write` | Pre-fills analyte name & unit |
| `Registrar resultado` | `LabsPanel` | `clinical:write`, value > 0 & valid timestamp | `POST /api/patients/:id/labs` (normalizes `"Creatinina sérica"` → `"creatinine"`) |
| `Importar laudo (PDF ou foto)` | `LabsPanel` in Resumo, Exames and Condutas | `clinical:write` | `POST /api/patients/:patientId/labs/extract-from-file` checks the active encounter (or its verified absence), exact chart heads and conflicts. It offers current results with page, line, excerpt, collection-date evidence and units. Historical/reference columns are not selectable; ambiguous/long/excess lines and pages without text are reported. Web allows explicit native desktop, browser or server OCR; hosted mode prefers authorized installed native OCR, otherwise supported browser OCR. Native execution requires a separate native consent dialog and can be revoked in AI settings, with `Ctrl+Shift+F8` on Windows. Device-supplied text is marked in provenance, and original-file archival and approval are unchanged. Optional label refinement uses the configured de-identifier and ZDR route. |
| `Confirmar e salvar exames no prontuário` / `Cancelar` | Lab report review | Extracting session and current chart revision | `POST /api/patients/:patientId/labs/proposals/:proposalId/approve` requires explicit per-result selection and acknowledgement of any incomplete extraction. It archives the original in an encrypted patient attachment and saves only the selected results with signed audit in one transaction. Reading a file alone does not create a result or close an exam order. `DELETE /api/patients/:patientId/labs/proposals/:proposalId` discards the proposal. |
| `Corrigir` → `Salvar correção` / `Cancelar` | `LabsPanel` | `clinical:write`, value > 0 & reason >= 3 chars | `PATCH /api/patients/:id/labs/:labId` (`LabResultCorrected.v1` immutable revision + audit + updates longitudinal creatinine) |

#### Tab `linha` (`timeline-panel.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `Tipo de registro` select & `Buscar na linha do tempo` input | All roles | Client-side filtering across consultations, prescriptions, exams, labs, accepted scores, documents, certificates |
| `Mostrar mais registros` | Filtered items > visible limit | Increases visible count by +20 |

#### Tab `consulta` (`encounter-workspace.tsx`, `consultation-panel.tsx`, `clinical-editor.tsx`, `encounter-live.tsx`, `encounter-ai-sidebar.tsx`)

| Button / Control | Component | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| `Iniciar atendimento` | `ClosedEncounterWorkspace` | `clinical:write`, no active encounter | `POST /api/consultations/start` starts the evolution with the selected template or uses the `isDefault` template when the request omits a choice. |
| Dock `Transcrição` / `Propostas IA` / `Condutas rápidas` | `ActiveEncounterWorkspace` | Active encounter | The workspace starts with Evolução and Transcrição. **Etapas do atendimento** links Gravação, Evolução, Revisar propostas, Condutas and Revisar e concluir. The navigation shows automatic proposal status and lets the clinician choose when to open the review pane. |
| Condutas `Sinais` / `Labs` / `Receitas` / `Exames` / `Atestados` | `ActiveEncounterWorkspace` | `recordsState === "ready"` | Internal tabs: only the active conduct is visible while inactive panels stay mounted with `hidden`, preserving `useClinicalFormDraft` autosave timers, `useBlocker` navigation guards, and ephemeral `Labs` / OCR import state across conduct switches. |
| `Assistente Clínico` | `ActiveEncounterWorkspace` | `clinical:write` | Navigates to `/chat` with `?patientId&consultationId` (confirms before interrupting active desktop audio recording; `/chat` links back to the consultation and preserves the consultation context when creating a thread). |
| `Informações` → gestação, amamentação, creatinina instável e terapia renal substitutiva | `ConsultationPanel` | `clinical:write` | Saves the reviewed status for this encounter through `PATCH /api/consultations/:id`. The Rx engine reads the signed clinical record on proposal and approval. |
| `Uso de IA` → `Escolha sobre IA neste atendimento`, `Registrar apoio da IA` | `ActiveEncounterWorkspace` (Evolução tab) | `clinical:write` to change; read-only text otherwise | `PATCH /api/consultations/:id` with `aiPreference` or `aiDecisionSupportNote`. `Atender sem IA` and `Paciente recusou o uso de IA` hide transcription, recording, QR pairing, `Propostas IA`, `Assistente Clínico`, dictation, document AI assist and lab report import, and offer `Converter campos IA em texto`; the server rejects the same AI routes with 409. |
| `Reabrir com auditoria` → `Reabrir` / `Cancelar` | `ClosedEncounterWorkspace` | `clinical:write`, reason >= 3 chars, revisão concluída confirmada (`expectedUpdatedAt`) | `POST /api/consultations/:id/reopen` |
| `Aplicar modelo de evolução` or `Aplicar modelo` | `ClinicalTemplatePicker` in the evolution and additional document editors | `clinical:write`, editor ready | Loads rich content from `GET /api/library/templates` and resolves placeholders with the current consultation context. Choose `Inserir no cursor` or `Substituir`. Replacing a nonempty document requires confirmation. |
| Formatting toolbar (`Título`, emphasis, alignment, lists, quote, divider, undo and redo) | `ClinicalEditor` | `editable` | Tiptap controls preserve formatting in Yjs. `Lista de tarefas` uses `TaskList` with checkable items. |
| `Inserir link` | `ClinicalEditor` | `editable` | An inline popover inserts, edits, or removes links. Link addresses accept HTTP, HTTPS, and mailto. |
| `Inserir tabela` → `Editar tabela` | `ClinicalEditor` | `editable`, selection inside a table for contextual actions | `TableKit` inserts a table with a header row. The contextual toolbar adds or removes rows and columns, toggles the header, and deletes the table. |
| `Ditado por voz` (Mic / MicOff) | `ClinicalEditor` | `editable`, browser Web Speech API | Starts only when the browser confirms local `pt-BR` recognition is available. Inserts the final transcript as a paragraph. |
| `Estruturar SOAP` → `Aplicar SOAP` or `Cancelar` | `ClinicalEditor` | `editable` | A populated note stays intact while the confirmation is open. `Aplicar SOAP` runs local deterministic `structureClinicalNote()` to organize the note into `Subjetivo`, `Objetivo`, `Avaliação`, and `Plano`. An empty note receives the SOAP structure directly. |
| `Preferências do editor` and `Modo foco` | `ClinicalEditor` | `editable` | Preferences set text size, line spacing, reading width, and word and character counts on this device. Focus mode expands the writing area. `Sair do modo foco` or `Esc` returns to the workspace. |
| `Recuperar evolução do rascunho` / `Usar evolução compartilhada` | `ConsultationPanel` | Protected draft differs from Yjs doc | Resolves draft divergence (`window.confirm` before overwriting Yjs) |
| `Tentar proteger novamente` / `Recarregar versão do servidor` | `ConsultationPanel` | Draft auto-save error | Retries `PATCH /api/consultations/:id/draft` or reloads server draft |
| `Salvar atendimento` (`Ctrl+S`) | `ConsultationPanel` | `canEdit()` (connected + synced) | `POST /api/encounters/:id/yjs/snapshot` → verifies sync → `PATCH /api/consultations/:id` |
| `Salvar documento` (`Ctrl+S` / `Cmd+S`) | `AdditionalDocument` | `clinical:write`, the open document has unsaved changes and a title | Saves the additional document with its expected revision. |
| `Descartar rascunho pessoal` | `ConsultationPanel` | `dirty` + `window.confirm` | Deletes the clinician’s protected draft and restores personal fields from the current saved consultation. Shared note text stays in the editor. |
| `Conectar celular (QR)` | `DesktopAudioBar` | `clinical:write`, AI allowed and HTTPS available | `Microfone desta consulta` requests `POST /api/encounters/:id/capture-session`. `Conectar ao servidor da clínica` opens the server pairing card. Only administrators mint a one-time token. |
| `Microfone` | `/microphone` | `clinical:write` | Follows the current encounter or lets the clinician choose one. Recording locks the target until capture ends. Leaving an active recording prompts for confirmation and waits for the final audio. |
| `Iniciar gravação` / `Cancelar início da gravação` / `Parar gravação` | Desktop and mobile audio capture | Active encounter and microphone permission | Starts capturing as soon as encrypted audio staging opens. Nemotron reads the staged frames when ready. Stopping finalizes transcription and queues the configured Scribe, score and prescription proposals for clinician review. The workspace shows the result, including failures, and reloads the latest automatic proposals within the same vault access. |
| `Abrir captura de áudio` | `EncounterTranscripts` | `clinical:write` | Opens `/capture/$encounterId` in new tab (`_blank`, session auth) |
| `Papel clínico do trecho` for voices identified by Nemotron, or `Falante do trecho` | `EncounterTranscripts` | `clinical:write` | `PATCH /api/encounters/:id/transcripts/:turnId` records a clinical role. The turn keeps its acoustic speaker ID. |
| Pending audio count, marked Scribe sections, score fields and prescription items | Encounter workspace | Recording stopped, `clinical:write`, pending clinical review | Opens `Revisar ponto de áudio`. `Ponto anterior` and `Próximo ponto` navigate open points. `Ouvir trecho` requests `GET /api/encounters/:id/uncertainties/:point/audio`. Confirming, replacing, editing or ignoring a point persists it via `PATCH /api/encounters/:id/uncertainties/:point`. A linked score refreshes via `POST /api/encounters/:id/scores/review`. |
| `Gerar rascunho clínico` → `Confirmar decisões selecionadas` | `EncounterAiSidebar` / claim review cards | Connected, `clinical:write`, AI allowed, current source revisions | Persists draft → `POST /api/encounters/:id/scribe/propose`; review each claim and its evidence. Supported claims may be accepted into the draft; held claims cannot be accepted as model-authored text. Explicit clinician edits remain clinician-authored. `POST /api/encounters/:id/scribe/decisions` records the decision, not a chart write; saving a verified marked paragraph may confirm recording. Stale sources require a new proposal and decisions. |
| `Histórico de revisão do Scribe` | `ScribeReviewHistory` | Authenticated encounter access | Reads `GET /api/encounters/:id/scribe/decisions`; distinguishes generation, review/draft and verified recording. |
| `Sugerir escores` or `Escolher calculadora` → `EmbeddedScoreCard` | `EncounterAiSidebar` + `@pluma/medcalc-ui` | Connected, `clinical:write` and AI allowed | `POST /api/encounters/:id/scores/propose` accepts a specific calculator even when automatic discovery is off. The picker and Omni share the same search. Partial fields recalculate on the server via `/api/medcalc/*`. Only explicit approval calls `POST /api/encounters/:id/scores/approve` and appends a summary to the note. |
| `Sugerir prescrições` → `RxProposalCard` (`Aprovar prescrição`) | `EncounterAiSidebar` + `@pluma/ui` | `clinical:write && safetyReady && recordsReady && !blocked` | `POST /api/encounters/:id/rx/propose`; requires selected meds + quantities + warning override if warnings; calls `POST /api/prescriptions/preview` then `POST /api/encounters/:id/rx/approve` |
| `Recarregar segurança clínica` / `Recarregar dados clínicos` | `ActiveEncounterWorkspace` | Error loading safety or records | Refetches blocked clinical queries |
| `Revisar e concluir` → `Confirmar conclusão` / `Voltar` | `ActiveEncounterWorkspace` | `clinical:write && recordsState === "ready"` | Commits snapshot and saves consultation (requires motivo, avaliação, conduta). `POST /api/consultations/:id/complete` checks the saved revision. |

#### Tabs `receitas`, `exames`, `atestados`, `revisoes`, `cadastro`

| Button / Control | Component | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| `Biblioteca de prescrições` → `Cenário`, `Especialidade`, `Buscar fármaco` | `RxLibrary` | `records:read` | `GET /api/prescriptions/catalog` → consultation sections, source pages and item-level audit. Contextual prescription entry point; standalone consultation remains in `/library` |
| `Conferência pediátrica` → `Conferir cálculo` | `RxLibrary` | `clinical:write` | `GET /api/prescriptions/pediatric-weight` refreshes the linked patient's weight after vital-sign changes. A manual weight remains selected until `Usar peso do prontuário`. Changing the weight used clears the previous result. `POST /api/prescriptions/pediatric-check` checks the entered source parameters and limits |
| Frequent med chips & `Duplicar última` | `PrescriptionPanel` | `clinical:write` | Populates active medication or copies latest prescription |
| Local medication reference buttons | `PrescriptionPanel` | `clinical:write`, query >= 2 chars | `POST /api/clinical-references/medications/search` → fills dose/route/frequency/instructions |
| `Adicionar medicamento` / `Remover` | `PrescriptionPanel` | `clinical:write` | Adds/removes medication rows |
| `Revisar receita` → `EmissionReviewDialog` (`Confirmar emissão` / `Confirmar alteração` / `Voltar e corrigir`) | `PrescriptionPanel` | `clinical:write`, all meds complete (+ outside-encounter reason >= 5 chars if no encounter) | Creation uses `POST /api/prescriptions/preview`. An amendment uses `POST /api/prescriptions/:id/preview` with the reviewed revision. Both previews show warnings and blocking alerts. Confirmation rechecks safety before creating or updating the prescription. |
| `Editar com revisão` / `Cancelar edição` / `Abrir prévia de impressão` | `PrescriptionPanel` | Edit needs `clinical:write` | Loads prescription into form for audited update, or opens `/print/prescriptions/$id` (`_blank`) |
| Group chips (`Check-up`, `Metabólico`, `Cardio`, `Tireoide`) & `Duplicar último` | `ExamRequestPanel` | `clinical:write` | Appends exam group or duplicates latest request |
| `Revisar solicitação` → `EmissionReviewDialog` (`Confirmar emissão` / `Confirmar alteração`) | `ExamRequestPanel` | `clinical:write`, exams + indication | `POST /api/exam-requests` or `PATCH /api/exam-requests/:id` |
| `Editar com revisão` / `Cancelar edição` / `Abrir prévia de impressão` | `ExamRequestPanel` | Edit needs `clinical:write` | Keeps the reviewed revision with the edit draft. A conflicting save leaves the draft available. Print opens `/print/exam-requests/$id` (`_blank`) |
| `Arquivar documento` / `Abrir arquivo` | `PatientDocumentsPanel` | Upload needs `clinical:write` | `POST /api/patient-documents?response=receipt` (base64 upload, max size checked; returns only the verified archive ID and size); download links `GET /api/patient-documents/:id/file` |
| `Revisar atestado` → `EmissionReviewDialog` (`Confirmar emissão` / `Confirmar alteração`) | `CertificatePanel` | `clinical:write`, body (+ startDate & durationDays if `medical_leave`) | `POST /api/certificates` or `PATCH /api/certificates/:id` |
| `Editar com revisão` / `Cancelar edição` / `Abrir prévia de impressão` | `CertificatePanel` | Edit needs `clinical:write` | Keeps the reviewed revision with the edit draft. A conflicting save leaves the draft available. Print opens `/print/certificates/$id` (`_blank`) |
| `Registro` `<Select>` & revision `<details>` | `PatientRevisionPanel` | All roles | Queries `GET /api/revisions?entityType=...&entityId=...` (patient, summary, consultations, prescriptions, exams, certificates, safety, labs) and shows Antes/Depois JSON |
| `Salvar cadastro` | `PatientEditPanel` | `clinical:write`, dirty, valid CPF | `PATCH /api/patients/:id` (optimistic lock on `updatedAt` & `revision`; `useBlocker` guards unsaved changes) |

### 5.7 Mobile Capture (`/capture/$encounterId`, `mobile-capture-page.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `Iniciar gravação` / `Cancelar início da gravação` / `Parar gravação` | `canRecord && connection === "connected"` | Streams 16 kHz PCM chunks over `WS /ws/encounters/:encounterId`, updates presence `isRecordingAudio`, toggles WakeLock |
| `Anotações rápidas` (Tiptap editor) | `canWrite && connection === "connected"` | Live Yjs sync with desktop `ConsultationPanel` |
| `Transcrição ao vivo` | Authorized capture session | Shows concurrent transcript previews. Finalizing a segment removes its own preview. |

### 5.8 Print Pages (`/print/*`, `print-page.tsx`)

| Button / Control | Gate / Condition | Leads to / Effect |
| --- | --- | --- |
| `Imprimir/PDF` | All required document queries loaded | `window.print()` |
| `Tentar novamente` | Any query failed (fail-closed) | `window.location.reload()` |

### 5.9 MedCalc Hub & Calculators (`/calculators*`, `medcalc/*`, `packages/medcalc-ui`)

MedCalc routes render `MedCalcLayout` inside `VaultAccessGate`, `SessionLayout`, and
`WebSocketProvider`. All evaluations run through the server's native Lean HTTP API
(`/api/medcalc/*`). When the Electron server closes or the connection drops, MedCalc disconnects
immediately along with the rest of the application and shows `Conexão protegida interrompida`.

| Button / Control | Route / Component | Leads to / Effect |
| --- | --- | --- |
| `Voltar ao prontuário` | `MedCalcLayout` | Navigates to the clinical dashboard (`/`) |
| `Sobre e privacidade` | `/calculators` & `CalculatorLayout` footer | Navigates to `/calculators/about` preserving hub search state |
| `Buscar calculadoras`, `Categoria`, `Finalidade clínica`, `Exibir` | `/calculators` | Updates URL search params (`?q&category&intent&view`) and filters `CATALOG` (lazy-loads fuzzy search) |
| `Limpar histórico` / `Limpar filtros` | `/calculators` | Clears recent calculators store / resets search params |
| Calculator card link | `/calculators` | Prefetches lazy chunk on hover/focus; navigates to `/calculators/$calculatorId?tool=...` |
| Star button (`CalculatorFavoriteButton`) | `/calculators` & `/calculators/$calculatorId` | Toggles favorite in cross-tab `calculatorPreferences` store |
| `Catálogo` / `Voltar às calculadoras` | `/calculators/$calculatorId` & `/calculators/about` | Navigates back to `/calculators` restoring previous filters & focus |
| `Buscar` (`Ctrl+K` / `Cmd+K`) → `CalculatorQuickSearch` | `CalculatorLayout` | Opens modal quick search (`Fechar`, `Limpar busca`, Arrow/Enter navigation to `/calculators/$calculatorId`) |
| Suite instrument selector | `SuiteCalculatorApp` | Updates `?tool=...` search param without losing suite state |
| `Limpar entradas`, `Confirmar respostas`, `Copiar resumo`, `Copiar completo`, `Ver resultado`, `Revisar entradas` | `SimpleCalculatorApp` | Resets form, confirms checklist defaults, copies formatted clinical text, jumps focus |
| `Destino` select, field checkboxes, `Confirmar e abrir`, `Cancelar`, `Dispensar resumo` | `PatientTransferActions` | Transfers reviewed patient inputs to empty fields of another tool in the same suite |
| `Método e referências` | `CalculatorLayout` footer | Scrolls to `#references` (`CalculatorDocumentation`) |

### 5.10 Audit (`/audit`, `audit-page.tsx`) & Settings (`/settings`, `settings-page.tsx`, `security-section.tsx`, `ai-settings-section.tsx`, `native-backup-panel.tsx`)

| Button / Control | Section / File | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| `Voltar ao painel` / `Tentar novamente` | `AuditPage` | Non-admin / fetch error | Navigates to `/` / refetches `GET /api/audit-events?limit=100` |
| `Salvar perfil` | `MyProfilePanel` | All roles | `PATCH /api/auth/profile` |
| `Ativar meu PIN` / `Alterar meu PIN` / `Remover PIN` | `MyPinPanel` | All roles (current password required) | `POST /api/auth/pin` / `DELETE /api/auth/pin` |
| `Alterar senha` | `MyPasswordPanel` | All roles | `POST /api/auth/change-password` (pauses & resumes WS supervisor via `renewSession`, revokes other sessions) |
| `Trancar cofre` | `VaultSecurityPanel` (`/settings?section=vault`, Administração) | `settings:manage` (`admin`) | Clears private state + `POST /api/vault/lock` |
| `Ativar auto-desbloqueio` / `Desativar auto-desbloqueio` | `VaultSecurityPanel` | `settings:manage` + master password | `POST /api/vault/os-unlock` |
| `Tempo de inatividade` `<select>` | `VaultSecurityPanel` | `settings:manage` | `PATCH /api/vault/security` (`inactivityTimeoutMinutes`: `null \| 5 \| 15 \| 30`) |
| `Exibir lista de perfis clicáveis na LAN` checkbox | `VaultSecurityPanel` | `settings:manage` | `PATCH /api/vault/security` (`exposeProfilesOnLan`) |
| `Gerar nova chave de recuperação` → `Copiar`, `Imprimir` | `VaultSecurityPanel` | `settings:manage` + master password | `POST /api/vault/recovery-key/regenerate` |
| `Trocar senha mestra` | `VaultSecurityPanel` | `settings:manage` | `POST /api/vault/recovery` (re-wraps same VMK) |
| `Preparar IA` | Settings (`/settings?section=ai`) | `clinical:write` | `Verificar IA no servidor` refreshes service status and checks local models. Detected resources fill empty roles on request. Managed roles are read-only. An administrator activates them in `Recursos locais` on the host. |
| `Baixar instalador do VIDaaS Connect` | Perfil e agenda → Assinatura digital ICP-Brasil, Electron local Windows | Native save dialog; fixed official installer URL, pinned length and SHA-256; no execution or overwrite. Browser and remote clients show the official vendor page. |
| `Preparar recursos locais` / `Agora não` | Dashboard (`/`) | `settings:manage`, loopback on a supported Desktop platform with pending resources | Opens `/settings?section=resources` or dismisses the setup card for this profile in the current browser. |
| `Recursos locais` / `Baixar e instalar selecionados` | Settings (`/settings?section=resources`) | `settings:manage`, loopback on a supported Desktop platform | Lists platform-compatible resources. `GET /api/settings/local-resources` supplies free disk space, estimated requirements, readiness, remaining download bytes, speed and queue state. `POST /api/settings/local-resources` runs one operation at a time. Bulk setup defaults to hardware-recommended pending resources, prepares smaller selected resources first and tests them in sequence. Canceling preparation stops the queue; during tests the queue stops after the current test. Repair retains valid artifacts. The optional Inkling import verifies a selected local model before copying it into managed storage; activation still requires a successful test. |
| `Consultar catálogo do Strata` | Settings (`/settings?section=resources`) | `settings:manage`, loopback on a supported Desktop platform | `GET /api/settings/local-resources/strata-catalog` reads published Inkling pack availability and sizes. The host compares memory requirements locally. The physician installs the chosen pack in Strata and connects it through `Preparar IA`. |
| `Privacidade e diagnósticos` | Settings (`/settings?section=telemetry`) | `settings:manage` | `GET /api/settings/telemetry` reads technical session aggregates and exporter status; `PATCH /api/settings/telemetry` changes independent local, usage, performance and error preferences, including revocation of external sharing. |
| `IA neste computador` | Remote Electron Settings | Native origin-scoped execution grant | Lists sanitized fixed-catalog resources; install, test, update and activation require native confirmation. Foreground native decision preference can be selected; hosted deidentification stays on the server. Revocation stops workers. |
| `Salvar provedores de IA` | `AiSettingsSection` (`/settings?section=ai`, Administração) | `clinical:write` na IU e no servidor (a rota `PUT /api/settings/ai` autoriza `clinical:write`) | `PUT /api/settings/ai` saves the six role settings (`stt`, `deidentifier`, `scribe`, `score_router`, `score_extractor`, `rx_selector`). `NVIDIA Nemotron` is available under `Transcrição de áudio`, `OpenMed PII Português` under `Desidentificação local`, `Liquid d1-2B Q8_0` under `Seleção de escores` and `Seleção de prescrições`, and `Cloud ZDR` for Scribe, scores, and prescriptions. |
| `Copiar link` / `Testar conexão` | `SettingsPage` (`EndpointRow`) | All roles | Copies endpoint URL / probes `GET <url>/healthz` |
| `Salvar configurações` | `DocumentSettingsForm` (`/settings?section=documents`, Administração) | `settings:manage` | `PATCH /api/settings` (clinic header & document footer) |
| `Criar usuário` | `UsersPanel` | `users:manage` (`admin`) | `POST /api/users` |
| Role `<select>` per user | `UsersPanel` | `users:manage`, `user.id !== ownId` | `PATCH /api/users/:id` |
| `Gerenciar sessões` / `Ocultar sessões` → `Revogar sessão` | `UsersPanel` | `users:manage` | `GET /api/users/:id/sessions` → `DELETE /api/users/sessions/:id` |
| `Redefinir senha` → `Confirmar redefinição` / `Cancelar` | `UsersPanel` | `users:manage`, `user.id !== ownId`, reason >= 5 chars | `POST /api/users/:id/reset-password` (revokes sessions & clears PIN lock) |
| `Remover usuário` → confirm dialog | `UsersPanel` | `users:manage`, `user.id !== ownId` | `DELETE /api/users/:id` (rejects self with `400` and last admin with `409`; revokes sessions & emits `UserRemoved.v1`) |
| `Criar cópia completa agora` | `NativeBackupPanel` (`/settings?section=data`, Administração) | `settings:manage` | `POST /api/vault/snapshots` (queues background job) |
| `Descartar minhas prévias pendentes` | `NativeBackupPanel` | `settings:manage` | `DELETE /api/vault/restore/transient` |
| `Baixar .plumavault` / `Baixar cópia anterior preservada` | `NativeBackupPanel` (`JobRow`) | `settings:manage`, succeeded snapshot/restore job | Downloads `GET /api/vault/snapshots/:id/file` |
| `Enviar arquivo criptografado` → `Validar cópia antes de restaurar` → `Restaurar cópia validada` | `NativeBackupPanel` | `settings:manage` (upload <= 64 MiB or local path, passphrase >= 12, confirmation `RESTAURAR`) | `POST /api/vault/restore/uploads` → `POST /api/vault/restore/preflight` → `POST /api/vault/restore/apply` |
| `Salvar rotina de cópias` | `BackupPolicyForm` | `settings:manage` | `PATCH /api/vault/backup-policy` (5–10080 min) |
| `Gerar token` / `Gerar novo token` / `Copiar` / `Revogar` | `PairingPanel` (`/settings?section=team`, Administração) | `settings:manage` | `POST /api/pairing-tokens` / `DELETE /api/pairing-tokens/:id` |
| `Remover dados locais…` | `DesktopLocalDataPanel` (`/settings?section=data`) | Packaged Electron with the default profile. Only the settings button requires `settings:manage`. | Cleanup is a local operator action. The trusted main frame, including a remote session, can request the native prompt regardless of role. The operator must confirm shutdown (Cancel by default) before Electron relaunches the wizard. All categories start unchecked. |
| `Desativar execução de IA local` | `Ctrl+Shift+F8` on Windows | Remote Electron window, any role | Revokes the device grant. Closing the window also revokes it. Users with `clinical:write` can also choose `Configurações → Preparar IA → Revogar execução local`. |
| `Conectar Google Agenda` → `Autorizar no Google` | `CalendarPanel` (`/settings`, Perfil) | `clinical:write` and configured hub | `POST /api/integrations/google-calendar/connect` issues the consent link. Google returns to `GET /api/integrations/google-calendar/callback`. Electron opens consent in the system browser. |
| `Direção da sincronização` / `Calendário` → `Salvar calendário` | `CalendarPanel` (`/settings`, Perfil) | `clinical:write` with a valid grant | `GET /api/integrations/google-calendar/calendars` lists eligible calendars. `PUT /api/integrations/google-calendar` validates and saves direction and calendar. |
| `Sincronizar agora` | `CalendarPanel` (`/settings`, Perfil) | `clinical:write` with a selected calendar | `POST /api/integrations/google-calendar/sync` queues a job. `GET /api/integrations/google-calendar` reports status, the last sync time, and sanitized errors. |
| `Cancelar autorização` / `Desconectar Google Agenda` | `CalendarPanel` (`/settings`, Perfil) | `clinical:write` with pending consent or a grant | `POST /api/integrations/google-calendar/disconnect` cancels consent, removes local credentials and imported busy blocks, and requests provider revocation. |
| `Segurança e lacunas de conformidade` / `Guia de acesso remoto` | `SettingsPage` | All roles | Opens `/docs/security-compliance.md` and `/docs/access-local.md` (`_blank`) |

### 5.11 Native Vault Isolated Workspace (`/vault/*`, `native-vault/*`)

| Button / Control | Route / Component | Gate / Condition | Leads to / Effect |
| --- | --- | --- | --- |
| `Criar administrador` | `InitialAdminForm` | `needsSetup === true` | `POST /api/setup/admin` |
| Profile buttons / `Desbloquear` / `Entrar` / `Usar senha` / `Usar PIN rápido` | `NativeLoginForm` | Unauthenticated | `POST /api/auth/sign-in/pin` or `/password` → `/vault/patients` |
| `Trancar cofre` / `Bloquear sessão` | `NativeVaultLayout` (`AppShell`) | `settings:manage` / All | `POST /api/vault/lock` / `POST /api/auth/lock-session` |
| `Cadastrar paciente` / `Anterior` / `Próxima` / patient link | `/vault/patients` | Create needs `patients:write` | `POST /api/patients` → `/vault/patients/$patientId`; search via `POST /api/patients/search` |
| `Voltar para pacientes` / `Salvar correção` / `Recarregar cadastro` | `/vault/patients/$patientId` | Edit needs `patients:write` + reason >= 3 chars | Navigates to `/vault/patients`; `PATCH /api/patients/:id` (409 reveals `Recarregar cadastro`) |

## 6. Keyboard Shortcuts & Text Macros

| Shortcut / Macro | Active Scope | Effect | Conflict / Caveat |
| --- | --- | --- | --- |
| `Ctrl+Shift+F8` | Remote Electron on Windows | Revokes local AI execution and cancels any active job | Handled by Electron independently of the signed-in role. |
| `Ctrl+L` / `Cmd+L` | Anywhere in clinical `AppShell` | Locks session (`POST /api/auth/lock-session` → `/login`) | Keeps vault unlocked; ignores Alt/Shift combos |
| `Ctrl+K` / `Cmd+K` | Global clinical shell / `/patients/$patientId` / `/calculators/$calculatorId` | Opens global `CommandPalette` anywhere in the shell, **Omni** on `/patients/$patientId` (`clinical:write`), or MedCalc `CalculatorQuickSearch` on `/calculators/$calculatorId` | Context-specific: patient chart and calculator detail keep their dedicated quick dialogs; ignored while another modal is open, so it never stacks a second modal |
| `Ctrl+S` / `Cmd+S` | Active consultation or open additional document (`clinical:write`) | Saves the mounted evolution or additional document | The active editor's save conditions apply. |
| `Alt+N` | `/patients/$patientId` | Switches to `?tab=consulta` | Does not auto-start encounter if none is active |
| `Alt+P` | `/patients/$patientId` | Switches to `?tab=receitas` | Works across all roles (read-only for `viewer`) |
| `Esc` | Modals, `OmniDialog`, `SafetyQuickAdd` | Closes open modal/quick-add | Blocked while a commit mutation is pending; in a dirty editor it first asks "Descartar alterações?" as a state of the same modal |
| `ArrowLeft` / `ArrowRight` / `Home` / `End` | Patient detail tablist | Moves between the 8 chart tabs | Updates `?tab=...` and restores tab focus |
| `;` | Editable `ClinicalEditor` | Opens text macro autocomplete. Defaults are `;id`, `;motivo`, `;ef`, and `;conduta`. | Choose a suggestion or press Space after an exact shortcut to expand it. |

In **Configurações → Editor clínico**, set reading preferences or open **Gerenciar macros**.
Custom macros are stored on this device. The macro dialog can edit, import, and export them.
The editor toolbar also opens reading preferences and focus mode.

In **Biblioteca → Modelos**, **Editor completo** uses `ClinicalEditor` for authoring and
**Visualizar** renders the formatted document read-only. **Por seções** supports editing,
ordering, and adding sections. Use the variable chips or the `/` menu to insert placeholders
for patient name, age, birth date, CPF, clinical date, professional, CRM, allergies, and active
problems. The model retains the `{{key}}` tokens. Applying it from the editor resolves them
with the current consultation context. **Definir como padrão** sets `isDefault` so a new
consultation starts with that model when the clinician leaves the choice at its default.

## 7. Roles, Permissions & Safety Gates (`packages/contracts/src/permissions.ts`)

| Role | Granted Permissions | Visible / Enabled UI Capabilities |
| --- | --- | --- |
| `admin` | `records:read`, `patients:write`, `clinical:write`, `audit:read`, `settings:read`, `settings:manage`, `users:manage` | Full clinical & administrative access: Audit, Users/Sessions, Backups/Restore, Vault Lock & Security, Document Header, Pairing Tokens, AI Providers, API Keys/MCP |
| `clinician` | `records:read`, `patients:write`, `clinical:write`, `settings:read` | Full clinical chart, Omni, Encounters, AI proposals, AI provider settings (`/settings?section=ai`), Export, MedCalc, own Profile/PIN/Password, Google Calendar. No Audit, Users, Backups, Vault Lock, Pairing, or API Keys/MCP |
| `viewer` | `records:read`, `settings:read` | Read-only chart, timeline, revisions, print, MedCalc, own Profile/PIN/Password. Cannot start/edit encounters, use Omni, emit docs, export, or manage settings |
| `captureToken` (short-lived) | Encounter-scoped audio + Yjs note + live transcript only | Standalone `/capture/$encounterId?captureToken=...`. Cannot commit chart, approve proposals, or view other patients |

Key fail-closed UI guards:
- **`safetyState !== "ready"`**: Disables `Omni` and blocks `PrescriptionPanel` + AI Rx approval (the header no longer has an `Emitir receita` button; the `Receitas` tab / `Alt+P` is the route).
- **`recordsState !== "ready"`**: Blocks encounter conduct panels and `Revisar e concluir` in `ActiveEncounterWorkspace`.
- **Blocking Rx alert (`severity: "blocking"`)**: Forces `blocked: true` in `RxProposalCard` and removes/disables `Aprovar prescrição` (also enforced server-side).
- **Encrypted auto-drafts**: Active encounters auto-save consultation text (`PATCH /api/consultations/:id/draft`) and form drafts (`vitals`, `prescription`, `examRequest`, `medicalCertificate` via `PATCH /api/consultations/:id/form-drafts/:formType`) with `useBlocker` navigation guards.

## 8. Realtime Channels & Query Invalidations

| Channel | File | Events / Payloads | Client Effect |
| --- | --- | --- | --- |
| `WS /ws` | `apps/web/src/features/websocket.tsx` ↔ `apps/server/src/native-websocket.ts` | `server.ready`, `audit.appended`, `record.changed`, `encounter.focus.changed`, `ai.settings.changed`, job events and session revocation | Invalidates the affected queries and clears private state on session loss. AI settings notifications carry no provider data. Personal changes reach only the clinician's sessions. Host activation changes reach users with clinical write access. |
| `WS /ws/encounters/:encounterId` | `encounter-live.tsx` & `mobile-capture-page.tsx` ↔ `native-encounter-websocket.ts` | Yjs binary sync (`syncStep1`, `syncStep2`, `yjsUpdate`), `presence` (`isRecordingAudio`), 16 kHz PCM frames, `transcript` (`interim`/`final`), AI `proposal` (`scribe`/`score`/`rx`) | Live collaborative Tiptap editing, live recording badge, real-time transcript feed, push-delivered AI proposal cards |

## 9. Agent Development Quick-Reference ("Where to Edit")

1. **Adding/changing a route**: Register in `apps/web/src/router.tsx` → add sidebar link (if top-level) in `apps/web/src/components/app-shell.tsx` → check `publicPaths` if unauthenticated.
2. **Adding an Omni command**: Update parser in `apps/web/src/lib/omni-input.ts` + unit tests in `apps/web/test/omni-input.test.ts` → add preview & mutation dispatch in `apps/web/src/features/patient-detail/omni-dialog.tsx` → update query invalidations in `refreshOmniResources` (`apps/web/src/features/patient-detail/index.tsx`).
3. **Adding a clinical write action**: Follow `AGENTS.md` order: `packages/contracts` → server authorization & routes (`apps/server/src/native-clinical-routes.ts` or `native-encounter-routes.ts`) → `packages/server-runtime` → API client (`apps/web/src/lib/api/*`) → UI component + `record.changed` invalidation in `apps/web/src/features/websocket.tsx`.
4. **Adding/updating a MedCalc calculator**: Edit Lean module in `formal/medcalc-lean/MedCalc/Calculators` + `Catalog.lean` + `EvidenceCatalog.lean` → run `bun run lean:verify` → adapter/schema in `packages/medcalc-core` → UI in `packages/medcalc-ui` (lazy registry; no clinical formulas in React).
5. **Updating this graph**: Keep `docs/architecture/app-ui-graph.md` synchronized whenever routes, header/tab actions, modals, shortcuts, or Omni commands change.

## 10. Android Thin Client Routes & Native Actions

`apps/android/src/App.tsx` owns the host connection, vault, and session gates. `workspace.tsx`
renders the native shell and routes from `navigation.ts`; the server embedded in Pluma Health Desktop
remains the sole authority for permissions, storage, and Lean MedCalc execution. Closing the
desktop server disconnects Android immediately into the `Conexão interrompida` gate with no offline
engine.

| Entry / Action | Source | Gate | Effect and reverse path |
| --- | --- | --- | --- |
| `Escanear QR Code` | `App.tsx`, `QrScanner.kt` | Android camera permission on first scan | Reads the server or encounter QR locally and shows the HTTPS origin for confirmation. Cancellation returns to the connection form. A server token must validate before the app saves the routes or opens login. |
| `Iniciar gravação` | `screens/patients/capture.tsx` | Connected encounter or scoped capture, Android microphone permission on first recording | Starts PCM capture after permission is granted. A refusal leaves the recording idle. |
| Calculator fields, `Editar dados`, `Resultado`, `Nova avaliação` | `screens/medcalc.tsx`, `screens/medcalc/*` | Connected authenticated session (`records:read`) | Evaluates via the server's native Lean engine (`/api/medcalc/*`). Native graph controls expose points, series and tables; neonatal bilirubin keeps an editable measurement history. NIHSS stimuli open from the relevant item and return to the scoring form. |
| `Calcular para revisão`, `Confirmar aprovação do escore` | `screens/patients/score-completion.tsx` | Connected encounter and `clinical:write` | Requests the inputs required by the selected descriptor branch, previews the native result, and submits the reviewed fields for server verification and explicit approval. Editing an answer clears the preview. |
| Copy / share calculator result | `screens/medcalc/result-actions.tsx` | Completed result available | Shows inputs, result, versions, warnings and references for review, then copies to the sensitive clipboard or opens the Android share chooser. Cancellation preserves the form. |
| Extended patient profile | `screens/patients/chart.tsx` | `clinical:write` for changes | Edits additional phones, companions, vaccines and care goals with stable item IDs. Review precedes save; optimistic revision checks block overwriting a newer record and retain the local draft for reconciliation. |
| `Anexar documento`, `Salvar ou abrir uma cópia` | `screens/patients/documents.tsx`, `patient-files.ts` | Read permission for download; `clinical:write` for upload | SAF selects or saves a file, scoped to the current patient and access epoch. Upload reviews metadata before mutation; download confirms the plaintext destination. Cancel or lost access ends the operation. |
| `Exportar dados do paciente` | `screens/patients/exports.tsx` | `clinical:write` and `records:read` | Reviews the patient, export type, purpose and explicit confirmation before opening SAF. The shared export endpoint applies authorization and auditing. |
| Rich collaborative evolution commands | `screens/patients/shared-note.tsx`, `note-edit.ts` | `clinical:write` and connected encounter | Native controls edit marks, links, headings, lists, task markers, alignment and tables in the existing evolution's Yjs document. Immutable view snapshots update after local or remote changes. Reviewed block versions prevent stale replacement; local undo preserves remote edits. |
| Template section editing / ordering | `screens/library-template-sections.tsx`, `packages/client-runtime/src/template-sections.ts` | Library write permission | Adds, removes and reorders sections with stable IDs and a live preview. Web and Android share the same conversion: unchanged sections retain their original structured nodes; editing one section's text does not flatten the other sections. |
| `Importar laudo (PDF ou foto)` | `screens/patients/lab-import.tsx` | `clinical:write` | Selects a report through SAF and presents page excerpts beside editable results. Confirmation uses the same versioned approval route as Web. |
| PDF import / `Usar OCR local` | Web `knowledge-section.tsx` and `knowledge-import.ts`. Android `screens/library.tsx` and `PatientFiles.kt` | `clinical:write` | Extracts selectable text on the client. Scanned PDFs can use `POST /api/ocr/extract` on the clinic host, the bundled browser OCR worker on Web, or an authorized native desktop OCR worker. The clinician reviews the text before saving. Failures and cancellation preserve the draft. |
| Assistant send / cancel | `screens/assistant.tsx`, `packages/client-runtime/src/assistant` | Authenticated non-capture session | XHR delivers incremental SSE text on Hermes. Citation details appear with the final response. Cancel, access loss or a changed cookie epoch stops delivery; a failed remote cancellation still aborts local streaming and clears the pending preview. |

Android hides the workspace and the contents of native dialogs while foreground access is checked.
Reauthorizing the same workspace preserves open forms. A committed `vault.security.changed` event
refreshes the inactivity deadline on each connected Android client. Leaving session or QR audio
capture through navigation waits for recording finalization. A finalization error keeps capture open.

Native file transfers must recheck both their generation and the inactivity deadline after the
system picker returns and before any queued open action.
