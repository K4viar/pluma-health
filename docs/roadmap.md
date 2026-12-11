# Roadmap do Pluma Health

Este arquivo registra funcionalidades planejadas e próximas prioridades do produto, sem misturar escopo futuro com capacidades já entregues.

## Próximas prioridades

### 1. Gráficos de evolução clínica no Prontuário (Web/Desktop e Android)

- **Sinais vitais seriados:** curvas temporais de PA sistólica/diastólica, FC, FR, temperatura, SatO2 e peso/IMC com faixas de referência visuais e comparação direta entre atendimentos.
- **Exames laboratoriais seriados:** evolução temporal de creatinina/TFGe, HbA1c, hemoglobina, perfil lipídico e TSH a partir dos fatos laboratoriais estruturados do prontuário, preservando data da coleta, unidade e referência.
- **Paridade visual:** gráficos leves e acessíveis nos temas claro e escuro, com suporte a modo performance e navegação por teclado.

### 2. Assinatura digital externa (ICP-Brasil / provedores habilitados)

- Conectar um adaptador real ao `ExternalPrescriptionProviderPort` existente ([rx-provider-port.md](architecture/rx-provider-port.md)), preservando consentimento explícito, auditoria e a mesma entrega pós-assinatura (compartilhar com o paciente ou imprimir) já disponível no fechamento da consulta.

### 3. Validação em hardware físico e distribuição

- Verificação da captura física de microfone, seletor SAF de arquivos `.plumadelta`/`.plumavault`, abertura de links QR nativos e compartilhamento em aparelhos Android físicos.
- Assinatura de código e notarização dos instaladores Desktop (Windows NSIS, macOS DMG e Linux AppImage).
