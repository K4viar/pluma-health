# Segurança e escopo do Pluma Health

O cofre usa SQLite em modo WAL no host desktop **Pluma Health Desktop (Electron)**. O servidor embutido
criptografa os registros clínicos, os dados de identidade e os anexos antes da gravação. O cabeçalho
do SQLite permanece legível. Após o desbloqueio, o host desktop autorizado processa dados clínicos
em memória. Proteja o computador host e restrinja o acesso físico e de rede (LAN ou Tailscale).

O cofre v10 usa AES-256-GCM para criptografar o conteúdo e ML-DSA-65 para assinar o histórico
e os artefatos de recuperação e sincronização. O perfil remoto Caddy exige TLS 1.3 com a troca de
chaves híbrida `X25519MLKEM768`. A autenticação do servidor segue o certificado configurado.
O perfil privado Tailscale Serve usa o HTTPS do Tailscale.
A validação formal FIPS 140-3 exige um módulo criptográfico validado para o ambiente de execução.
[Cofre e recuperação](architecture/vault-and-recovery.md) · [Acesso remoto](access-local.md)

- Web e Android operam como clientes remotos finos, sem banco de dados local nem motor de cálculo
  offline. Fechar o Pluma Health Desktop encerra o servidor embutido, fecha os WebSockets ativos com
  código `1001` e remove o estado privado exibido nos clientes conectados.
- Desbloquear o cofre e entrar com uma conta são operações separadas. As permissões da conta
  limitam o acesso a prontuários e funções administrativas.
- A auditoria mantém um histórico assinado de acessos e alterações. Guarde um checkpoint assinado
  fora do cofre para detectar a restauração de uma cópia antiga.
- Mantenha o cofre ativo, o WAL e os anexos no computador host. Use snapshots criptografados e
  verificados para cópias externas. A restauração exige conferência e confirmação e revoga as
  sessões.
- A exportação de prontuário em JSON exige confirmação. O arquivo exportado fica em texto claro
  e precisa de proteção fora do aplicativo.
- Propostas de IA exigem aprovação clínica antes de gravar no prontuário. Alertas de prescrição
  com severidade de bloqueio impedem a emissão. A transcrição usa um serviço local confiável no
  host.
- O OCR recebe arquivos por conexão direta em loopback. O OCR e os serviços de IA locais
  ignoram o proxy HTTP do ambiente do servidor.
- Inferência integralmente local não exige o modelo PII. Serviços externos de texto exigem
  rota ZDR autorizada. Por padrão, o modelo local `deidentifier` identifica trechos para
  pseudonimização reversível; o mapa permanece em memória. Falhas impedem o envio, sem
  fallback para texto direto. Texto direto exige opção explícita e autorização específica
  do operador vinculada à rota e credencial. Consulte a [política de IA e privacidade](ai-privacy.md).
- O Google Agenda é opcional e exige consentimento OAuth 2.0 com PKCE. O servidor guarda os
  tokens sob uma chave AES-GCM derivada para essa integração dentro do cofre criptografado. O
  navegador de consentimento pode usar outra sessão de navegador. O retorno só é aceito enquanto
  a sessão Pluma Health que iniciou a autorização e a mesma abertura do cofre estiverem válidas.
  Cada hub mantém sua própria autorização, seleção de calendário e bloqueios importados. A
  desconexão registrada por um par em um delta preserva o vínculo local.
- A integração envia os horários de início e término dos agendamentos atribuídos ao profissional,
  um título fixo, visibilidade privada e um identificador opaco. Nome de paciente, CPF, contato,
  motivo e anotações ficam na clínica. Os eventos externos geram apenas intervalos ocupados.
  Títulos, descrições e participantes de eventos externos ficam no Google.
- Desconectar remove o acesso local e os bloqueios importados e solicita revogação ao Google.
  Se a revogação falhar, a tela instrui o profissional a revogar o acesso na própria conta.
  Horários já publicados permanecem no calendário externo até serem removidos por quem o gerencia.
- O endereço de captura por QR contém um token temporário de uma só consulta. Compartilhe-o
  apenas com o dispositivo de captura autorizado.
- No cliente Android, as miniaturas da tela de apps recentes (Recents) são protegidas via
  `setRecentsScreenshotEnabled(false)` no Android 13+ e por cobertura opaca nativa ao sair de
  primeiro plano no Android 12 ou anterior. Capturas de tela voluntárias em primeiro plano não são
  bloqueadas pelo aplicativo e precisam ser protegidas fora dele assim como arquivos exportados.

A emissão de prescrição continua registrando metadados simbólicos; a impressão/PDF por si só
não confere assinatura digital. Há um fluxo experimental separado para assinar o PDF com ICP-Brasil,
com revisão explícita e verificação local; consulte [os limites e requisitos de ativação](architecture/vidaas-signing.md). O aplicativo não reivindica conformidade com LGPD, SBIS, CFM, ICP-Brasil ou ANVISA, validade
legal de documentos ou certificação como dispositivo médico.

Siga as instruções de [acesso local e recuperação](access-local.md) para configurar a rede, guardar
a chave de recuperação e restaurar um snapshot.

### Afinidade de cache de IA

O transporte local Strata/Inkling pode solicitar um checkpoint de prefixo em memória após
reconhecer o endpoint loopback e o modelo configurado. O checkpoint não substitui o texto
clínico nem a instrução do médico e não reutiliza respostas clínicas.

Para OpenRouter, cada entrada em `PLUMA_ZDR_ALLOWLIST` autoriza exatamente um
modelo sem sufixos de roteamento ou presets. O bloco `openRouter` exige
`strictZdrVerified: true`, `approvedCredentialRef` (igual ao `apiKeyRef` da
credencial efetivamente configurada) e `providers` com os slugs completos dos
endpoints específicos, incluindo a variante ou região após a barra. Slugs
genéricos de provedor são rejeitados porque podem abranger múltiplos endpoints.
Se um endpoint não tiver um slug específico, não o habilite nesta rota.
Não invente um sufixo. Revise a lista oficial atual
(https://openrouter.ai/api/v1/endpoints/zdr) e copie o slug da página do modelo.

Antes de atestar `strictZdrVerified`, o operador deve conferir, na conta,
organização e guardrail da chave correspondente: ZDR estrito (sem Safety
Retention), armazenamento de prompts/respostas e Temporary Output Storage
desativados, nenhum plugin ou preset padrão, nenhuma compressão automática
do contexto e termos de tratamento adequados para dados de saúde. Confira
também os limites de contexto e suporte a saídas estruturadas de cada endpoint.
Não habilite o modelo se qualquer condição não puder ser confirmada. A
atestação não é verificação remota automática. Revise-a ao trocar a chave,
alterar configurações ou mudar a política de um endpoint.

O transporte aceita exclusivamente o contrato de chat textual permitido,
rejeita campos desconhecidos e ferramentas, plugins, presets, identificadores
de sessão fornecidos pelo chamador, modelos alternativos e modificadores de
roteamento. O modelo no corpo deve corresponder ao modelo aprovado. Somente
o transporte acrescenta a política de ZDR, o bloqueio de coleta de dados e
fallbacks, a exigência de parâmetros suportados e a afinidade opaca. A
pseudonimização local é padrão e obrigatória nas rotas configuradas para essa proteção; texto direto exige autorização adicional vinculada à credencial. Um modelo injetado não pode
substituir o transporte em nuvem quando a proteção ZDR ou a autorização
gerenciada se aplicaria. O mesmo contrato se aplica em instalações próprias.

A afinidade usa um identificador HMAC opaco com uma chave aleatória por
referência de credencial, separado por cofre, profissional, escopo, rota e modo de pseudonimização.
Nenhum identificador clínico bruto nem a referência da credencial é enviado
nesse campo. Afinidade não garante acerto de cache nem substitui ZDR.

O checkpoint explícito local fica desativado por padrão. O operador pode habilitar
`PLUMA_INKLING_PREFIX_CACHE=1` apenas no runtime gerenciado e com escopo clínico
autorizado. O motor mantém KV em memória; a afinidade não é isolamento criptográfico
de slots e a implementação não garante limpeza por troca de profissional ou cofre.
Não habilite o modo experimental em ambientes compartilhados até validar a limpeza
de estado e o ciclo de vida do motor. O desligamento do runtime encerra o cache.
A fila opcional de afinidade é separada do checkpoint.
