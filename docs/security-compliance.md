# Segurança e escopo do Pluma Health

O cofre usa SQLite em modo WAL no host desktop **Pluma Health Desktop (Electron)**. O servidor embutido
criptografa os registros clínicos, os dados de identidade e os anexos antes da gravação. O cabeçalho
do SQLite permanece legível. Após o desbloqueio, o host desktop autorizado processa dados clínicos
em memória. Proteja o computador host e restrinja o acesso físico e de rede (LAN ou Tailscale).

O cofre v10 usa AES-256-GCM para criptografar o conteúdo e ML-DSA-65 para assinar o histórico
e os artefatos de recuperação e sincronização. O perfil remoto usa TLS 1.3 com a troca de
chaves híbrida `X25519MLKEM768`. A autenticação do servidor segue o certificado configurado.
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
- Serviços de texto em nuvem exigem rota ZDR autorizada e desidentificação antes do envio.
  A função `deidentifier` usa um modelo no próprio host para localizar identificadores. O servidor
  usa marcadores reversíveis no texto enviado e mantém o mapa em memória. Falhas de
  configuração, desidentificação ou validação impedem o envio. A detecção depende do modelo
  local e das verificações de identificadores conhecidos.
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

As assinaturas de prescrição são metadados simbólicos. A impressão e o PDF não conferem assinatura
legal. O aplicativo não reivindica conformidade com LGPD, SBIS, CFM, ICP-Brasil ou ANVISA, validade
legal de documentos ou certificação como dispositivo médico.

Siga as instruções de [acesso local e recuperação](access-local.md) para configurar a rede, guardar
a chave de recuperação e restaurar um snapshot.

### Afinidade de cache de IA

O transporte local Strata/Inkling pode solicitar um checkpoint de prefixo em memória após
reconhecer o endpoint loopback e o modelo configurado. O checkpoint não substitui o texto
clínico nem a instrução do médico e não reutiliza respostas clínicas.

Para OpenRouter, a entrada autorizada na allowlist deve conter `openRouter` com
`strictZdrVerified: true` e `providers` (lista não vazia de identificadores dos endpoints
aprovados). Essa declaração é uma atestação do operador, não uma verificação remota automática:
confirme o guardrail ZDR estrito, a desativação de armazenamento de prompts, do Temporary
Output Storage e de retenção para segurança, e a compatibilidade de cada endpoint antes de
autorizar o envio. A requisição exige ZDR, proíbe coleta de dados e fallback para outros
provedores, e o transformador de roteamento remove campos que poderiam reabilitar plugins,
busca na web ou roteamento alternativo. A desidentificação local continua obrigatória.
Um modelo injetado não pode substituir o transporte em nuvem quando o guardrail ZDR ou a
autorização gerenciada se aplicaria: o registro rejeita essa configuração em vez de enviar
sem as proteções. A afinidade de roteamento usa um identificador HMAC opaco, derivado de uma chave
aleatória do processo e separado por cofre, profissional, escopo e rota. Nenhum identificador
clínico bruto é enviado nesse campo. Afinidade não garante acerto de cache nem substitui ZDR.

O checkpoint explícito local fica desativado por padrão. O operador pode habilitar
`PEP_LOCAL_INKLING_PREFIX_CACHE=1` apenas no runtime gerenciado e com escopo clínico
autorizado. O motor mantém KV em memória; a afinidade não é isolamento criptográfico
de slots e a implementação não garante limpeza por troca de profissional ou cofre.
Não habilite o modo experimental em ambientes compartilhados até validar a limpeza
de estado e o ciclo de vida do motor. O desligamento do runtime encerra o cache.
A fila opcional de afinidade é separada do checkpoint.
