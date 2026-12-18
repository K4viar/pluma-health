# Roadmap do Pluma Health

Este arquivo registra funcionalidades planejadas e próximas prioridades do produto, sem misturar escopo futuro com capacidades já entregues.

## Próximas prioridades

### 1. Assinatura digital externa (comissionamento)

- O adaptador HTTPS opt-in do `ExternalPrescriptionProviderPort`, as rotas autenticadas, a auditoria prévia, a verificação PAdES AD-RB com arquivamento no cofre e os controles de Web/Desktop e Android já estão implementados ([rx-provider-port.md](architecture/rx-provider-port.md)).
- Permanecem pendentes a contratação/configuração de um provedor comercial habilitado, testes com certificado ICP-Brasil real e validação independente externa (como ITI VALIDAR).

### 2. Autenticação Google OIDC em produção

- O fluxo de handoff PKCE via navegador do sistema no Electron remoto (`--remote-url`) e no Android já está implementado e validado com provedor OIDC sintético ([cloud-hosting.md](architecture/cloud-hosting.md)).
- Permanece pendente o comissionamento com cliente OAuth real do Google em origem HTTPS de produção/staging.

### 3. Validação em hardware físico e distribuição assinada

- Verificação da captura física de microfone, seletor SAF de arquivos `.plumadelta`/`.plumavault`, leitura de QR por câmera e compartilhamento em aparelhos Android físicos (a validação atual cobre emulador Android 16 com TLS sintético).
- Validação em Windows realmente sem GPU nem drivers NVIDIA instalados, além de macOS e Linux em hardware alvo (a validação CPU-only em Windows usou `CUDA_VISIBLE_DEVICES=""` e `apps/local-ai/portable/cpu` em máquina com driver NVIDIA presente).
- Provisionamento de certificados comerciais de assinatura de código (Windows Authenticode) e credenciais Apple Developer ID / notarização para os instaladores Desktop; a configuração do `electron-builder`, os entitlements macOS, o fluxo condicional de CI com `SHA256SUMS` e o auxiliar local `bun run sign:windows` já estão no repositório (a matriz de release Linux/macOS segue pausada até habilitação explícita).
