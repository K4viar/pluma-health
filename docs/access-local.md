# Acesso local e recuperação

## Primeiro uso (Pluma Health Desktop)

O **Pluma Health Desktop (Electron)** é o servidor principal do prontuário em Windows, Linux e macOS.
Ele inicia automaticamente o servidor embutido (`pluma-health`), o motor clínico Lean nativo
(`medcalc_native`) e a interface gráfica em uma janela dedicada.

Ao abrir o aplicativo pela primeira vez, crie o cofre com uma senha mestra e guarde a chave de
recuperação fora do computador, depois cadastre o administrador. A senha da conta e a senha de
recuperação têm funções diferentes: não existe redefinição capaz de abrir um cofre sem a chave ou
senha mestra.

O servidor embutido escuta `127.0.0.1:8787` por padrão e armazena o cofre na pasta de dados do
sistema operacional (ou no caminho passado por `--vault` ou salvo em `desktop-config.json`, que
aceita apenas opções não secretas). Nenhum segredo em `.env` é necessário. Não coloque o arquivo de
trabalho, WAL ou journal em OneDrive, Dropbox ou outro diretório sincronizado. Use cópias
imutáveis `.plumavault` produzidas em Configurações.

**Ao fechar a janela do Pluma Health Desktop (inclusive no macOS), o servidor embutido encerra de forma
controlada**, fechando todas as conexões WebSocket com código `1001`, desconectando imediatamente
todos os clientes Web e Android e encerrando o motor Lean, os processos auxiliares de IA e o SQLite
WAL.

## Acesso privado pelo Tailscale Serve

No computador servidor, abra **Configurações → Acesso local e Tailscale** com a conta
administradora. Inicialize o cofre e o perfil local antes de configurar o acesso remoto.

1. Conecte o servidor e o celular à mesma Tailnet. Habilite o MagicDNS e os certificados HTTPS.
2. No servidor, consulte `tailscale serve status` e escolha uma porta HTTPS livre. Selecione a porta
   no Pluma e copie o comando gerado, por exemplo `tailscale serve --bg --https=443 http://127.0.0.1:8787`.
   Execute-o no servidor. Use uma porta exclusiva para o Pluma e mantenha o Funnel desativado nessa porta.
3. Reinicie o servidor com `--tailscale-serve-port 443`, ou inclua `"tailscaleServePort": 443` no
   `desktop-config.json` e reabra o Desktop. Use a mesma porta escolhida no passo anterior.
4. Abra o endereço HTTPS exibido nas configurações em outro dispositivo da Tailnet. Para parear,
   abra **Conectar celular (QR)** e gere um link de uso único. O endereço HTTPS configurado entra no
   QR do navegador e do Android. A entrada no prontuário continua exigindo a conta Pluma.

O servidor continua escutando no endereço local. O Serve restringe o acesso à Tailnet e termina o
HTTPS no próprio computador. Se a rota estiver indisponível na abertura, o Pluma inicia com acesso
local. Restabeleça o Serve e reinicie o Pluma para anunciar a rota no QR. Para remover o acesso, desligue a rota com
`tailscale serve --https=443 --set-path=/ off`, retire a opção do Pluma e reinicie-o. O perfil
com TLS híbrido obrigatório usa a configuração Caddy abaixo.
[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## Acesso remoto com TLS híbrido

Inicialize o cofre e o administrador no próprio computador. Para atender à rede local ou à
Tailnet, execute o Caddy no mesmo computador com o perfil
[`Caddyfile.pqc`](../packaging/Caddyfile.pqc).

1. Defina `PLUMA_HTTPS_ORIGIN` com a origem do proxy, por exemplo
   `https://clinica.tailnet.ts.net`. Defina `PLUMA_HTTPS_BIND` com o IP da interface da
   clínica ou da Tailnet. Em caso de outra porta para o servidor interno, defina
   `PLUMA_LOCAL_PORT` com a mesma porta passada ao Pluma Health.
2. Configure um certificado HTTPS que os clientes confiem. Para um nome `.ts.net`, habilite
   HTTPS na Tailnet e conceda ao Caddy acesso ao serviço de certificados do Tailscale.
   [Configuração de TLS do Caddy](https://caddyserver.com/docs/caddyfile/directives/tls)
3. Execute `caddy run --config packaging/Caddyfile.pqc --adapter caddyfile`. Inicie o Pluma Health com
   `--host=127.0.0.1 --public-url=https://clinica.tailnet.ts.net`, usando a origem que definiu.
4. Teste o login e a captura de áudio em cada navegador ou aparelho Android usado pela clínica.
   O perfil exige TLS 1.3 e `X25519MLKEM768`. Um cliente sem esse grupo não consegue se conectar.
   A autenticação do servidor usa o certificado HTTPS configurado.

O servidor interno recebe conexões só pelo endereço local. O Caddy termina o TLS, preserva o
cabeçalho `Host` e encaminha HTTP e WebSockets ao servidor interno. A proteção híbrida depende
do perfil do proxy que atende aos clientes. [RFC 10024](https://datatracker.ietf.org/doc/html/rfc10024)

Para desenvolver no repositório, use a versão do Bun definida em `.bun-version`. Use
`bun run dev:desktop` para abrir o Electron com o servidor embutido. Para rodar servidor e Vite
separadamente, use `bun run dev` com `PLUMA_WEB_ORIGIN=http://127.0.0.1:5173`.

Abra **Dispositivos → Conectar celular (QR)** no computador. Na tela da consulta, escolha
**Conectar celular (QR) → Conectar ao servidor da clínica**. Use um endereço HTTPS anunciado
pelo servidor. Se aparecer **Acesso restrito a este computador**, configure o acesso HTTPS antes
de parear. Um endereço como `127.0.0.1` no celular aponta para o próprio celular.

No Android, toque em **Escanear QR Code** e permita o acesso à câmera. Também é possível colar o
link de conexão no app. Pela câmera do sistema, abra o link HTTPS e escolha **Abrir no app Android**
ou continue pelo navegador. Confira os endereços da clínica antes de confirmar. Um token de uso
único, quando incluído pelo administrador, só prepara o acesso inicial. Entre com a conta da clínica
para abrir o prontuário.

## Captura no celular

Para acompanhar as consultas abertas no computador, entre com o mesmo perfil no celular e abra
**Microfone**. Escolha a consulta quando houver mais de uma e nenhuma estiver em foco. Confira
o nome do paciente antes de gravar. Se mudar de consulta no computador durante a gravação, o
celular mantém o vínculo original até você parar a gravação e confirmar a troca.

Para liberar a captura de um único atendimento, abra **Conectar celular (QR) → Microfone desta
consulta**. O código abre `/capture/:encounterId` por HTTPS com um token temporário da consulta.
No Android, escaneie pela tela de captura ou abra o app pelo link
da página. O acesso ao microfone é solicitado ao iniciar a gravação. O token dá
acesso à captura de áudio, ao rascunho colaborativo e à transcrição da consulta. Gravações no
prontuário e aprovações exigem a sessão do profissional. Ao expirar o token ou ao fechar o Pluma Health
Desktop, o celular descarta os dados clínicos da tela.

## MedCalc, exames e receitas

Todas as avaliações do MedCalc (no Pluma Health Desktop, na Web e no Android) executam nativamente no
motor Lean do servidor embutido (`/api/medcalc/*`) enquanto a sessão estiver conectada. Não há
motor WebAssembly nem modo offline nos clientes; ao fechar o Pluma Health Desktop, as calculadoras
também são desconectadas junto com o restante da aplicação.

Se a sugestão automática não incluir o instrumento desejado, abra **Revisar propostas → Escolher
calculadora** e busque pelo nome ou pela sigla. No Android, use **Calcular sob demanda**.
A escolha manual continua disponível quando a descoberta automática está desativada.
Revise os dados de cada proposta antes de aceitá-la. Os escores embutidos e
o Hub MedCalc usam o mesmo catálogo. Resultados laboratoriais estruturados preservam analito,
valor, unidade e data da coleta para a consulta e os protocolos de prescrição. O profissional
revisa propostas de IA. Um alerta de bloqueio impede a emissão.

## IA local e Cloud ZDR

### Recursos portáteis no Desktop

No primeiro acesso com o perfil administrador no Desktop, o painel oferece **Preparar recursos
locais**. Em **Configurações → Recursos locais**, use **Baixar e instalar selecionados** para instalar
e testar os recursos pendentes em sequência. Os recursos recomendados para a máquina começam
marcados; os demais são opcionais. Também é possível instalar uma função individualmente.
O painel mostra o volume recebido, a porcentagem e a velocidade em Mbps dos arquivos
do catálogo, além de estimativa de tempo restante durante a transferência. Verificação, extração,
dependências e testes são etapas distintas. A fila permite identificar falhas e tentar novamente
os recursos pendentes. É possível cancelar a preparação ou encerrar a fila após o teste atual. O prontuário
continua disponível durante o processo. Quando aparecer **Testado · falta ativar**, ative a função na
lista. Cada teste usa uma amostra fictícia.

Em **Configurações → Preparar IA**, confira o estado de cada função. Use **Verificar IA no servidor**
para repetir a consulta. As funções marcadas como **Gerenciado pelo servidor** ficam disponíveis
nos dispositivos conectados sem exigir a chave do serviço local. Para mudar essas funções, o
administrador deve usar **Recursos locais** no computador da clínica. Ao desativar uma função
gerenciada, a configuração pessoal anterior volta a valer, se existir.

O Electron fornece o `uv` nativo (`uv.exe` no Windows). No Windows x64, o instalador
também contém as DLLs redistribuíveis do Microsoft Visual C++, copiadas para os motores locais
sem exigir instalação global ou privilégios administrativos. Não é necessário instalar Python,
Git, CUDA Toolkit ou uv manualmente para os recursos gerenciados. O primeiro uso baixa o CPython portátil e instala as dependências
fixadas com SHA-256 no `uv.lock`. Novas instalações compartilham o interpretador por versão
e mantêm ambientes virtuais independentes para OCR, OpenMed e Nemotron. O cache gerenciado
reaproveita os arquivos idênticos por hardlinks ou clonagem quando o sistema de arquivos
permite. O tamanho instalado exibido é lógico, não o consumo físico dos arquivos compartilhados.
O OCR usa as bibliotecas nativas distribuídas com `tesserocr` e `pypdfium2`, sem instalar
essas bibliotecas nos perfis de IA.
Os downloads do catálogo retomam automaticamente após falhas temporárias, com até três novas
tentativas e timeout de inatividade de 60 segundos. Falhas de certificado ou SHA-256 não são
ignoradas. Os downloads do catálogo e das dependências aceitam as autoridades certificadoras confiáveis
do sistema. Em redes com proxy de inspeção HTTPS, a equipe de TI deve configurar a autoridade
da clínica no computador host.
O Liquid d1-2B e o OCR usam CPU. O Nemotron usa PyTorch CUDA BF16 em modo eager quando
disponível ou CPU FP32, com identificação de falantes ao vivo e refinamento dos segmentos. Aguarde
**Gravando** para começar a falar. O áudio já está sendo recebido pelo servidor enquanto o motor
de transcrição é preparado. Ao encerrar a última gravação ativa, o Pluma Health persiste os refinamentos,
encerra o Nemotron e libera a GPU antes de gerar texto com o Strata.

O catálogo gerenciado oferece OCR, Liquid, Nemotron e OpenMed PII em Windows x64, Linux x64
(glibc) e macOS Apple Silicon (macOS 15+). No Mac Intel (macOS 15+), oferece OCR e Liquid;
o PyTorch fixado não publica wheel oficial para essa arquitetura. O Inkling gerenciado requer
Windows x64 com GPU NVIDIA compatível. Em máquinas sem CUDA, os recursos compatíveis usam
PyTorch CPU, sem baixar o pacote CUDA. A disponibilidade de binários não substitui o teste de
prontidão no computador. A primeira instalação requer internet e espaço livre para os pesos,
as dependências e os arquivos temporários. O painel separa o espaço livre da unidade da estimativa
necessária e acompanha uma instalação por vez. No Linux e macOS, a pasta padrão dos recursos fica
no perfil do aplicativo, em `resources`.

No Windows, o perfil do app e o cofre padrão ficam em `%APPDATA%\Pluma Health`, e os recursos em
`%LOCALAPPDATA%\Pluma Health\data`. No macOS, os dados e o perfil ficam em
`~/Library/Application Support/Pluma Health`. No Linux, o perfil fica em
`$XDG_CONFIG_HOME/pluma-health` (padrão `~/.config/pluma-health`) e os dados do servidor ficam em
`$XDG_DATA_HOME/pluma-health` (padrão `~/.local/share/pluma-health`).
É possível escolher uma pasta curta e local antes
de instalar. A seleção rejeita OneDrive e outras pastas sincronizadas. As versões do motor e
dos pesos são fixadas pelo catálogo do app. Atualizar, reparar, voltar à versão anterior e
remover são ações manuais. O reparo verifica os artefatos e conserva os íntegros; os ambientes
Python antigos são preservados até o teste funcional do reparo. Instalações anteriores continuam
usando seu interpretador original. Desative a função antes de trocar ou remover a versão.
Na fila, recursos menores têm prioridade. O instalador limita downloads e extrações de
dependências para reduzir a concorrência com o prontuário, e informa o pacote em preparação.
Se já possuir o Inkling SQ-10 fixado pelo catálogo, use **Já tenho o modelo Inkling SQ-10**:
o arquivo é copiado e validado localmente, sem alterar a instalação externa; depois prepare
o Assistente normalmente. O valor de download restante passa a descontar esse modelo.

Para reproduzir o benchmark de dependências com um cache temporário aquecido, execute
`python tooling/benchmark-portable-deps.py --uv <uv> --python <python-3.13>`.
O benchmark instala somente as dependências do OpenMed, não baixa pesos nem acessa o cofre.

Para usar um servidor de modelos administrado fora do Pluma Health, configure-o em **Preparar IA**.

### Desinstalação e dados locais

A desinstalação interativa individual no Windows oferece cinco categorias independentes:
IA local, caches e downloads parciais, configurações desktop, backups nas pastas padrão e dados
clínicos/restantes. Todas começam desmarcadas. A tela estima o espaço por categoria e mostra
o progresso da limpeza.

No aplicativo instalado com o perfil padrão, um administrador pode abrir o assistente em
**Configurações → Backup e dados → Remover dados locais…**. No macOS, também é possível usar
**Pluma Health → Remover dados locais antes de desinstalar…**. Ao confirmar a abertura do assistente,
o aplicativo encerra o servidor local e desconecta os dispositivos. Depois da limpeza, remova o
aplicativo ou o AppImage normalmente.

Atualizações, desinstalações silenciosas e desinstalações para todos os usuários preservam os dados.
Para instalações de todos os usuários, cada usuário pode executar a limpeza no próprio perfil antes
da desinstalação.

A exclusão de prontuários ou backups exige confirmação adicional. Exporte e verifique um backup
independente antes de excluir. A limpeza recusa pastas redirecionadas e cofres em uso. A opção
de IA remove modelos, ambientes e o registro correspondente das instalações padrão, preservando
os prontuários. Caches e downloads parciais são uma categoria separada. O registro de instalações
personalizadas é preservado.
Pastas personalizadas fora dos diretórios indicados, backups externos e modelos de
terceiros não são removidos automaticamente; remova recursos gerenciados em pastas personalizadas
pelo painel de IA antes da desinstalação. A exclusão de arquivos não equivale a sanitização
criptográfica ou certificada da mídia.

### Modelo de texto no Strata

Em **Configurações → Recursos locais**, use **Consultar catálogo do Strata** para comparar os
pacotes nativos do Inkling disponíveis no momento. A sugestão usa a VRAM detectada na GPU NVIDIA
ou a memória unificada do Apple Silicon. A instalação das versões do catálogo externo acontece no
Strata. Desative o Assistente gerenciado antes de usar outro modelo para a mesma função.

1. No computador que roda o Pluma Health, instale o aplicativo do fornecedor pelo
   [guia oficial do Strata](https://www.stratat.com/en/install).
2. Se o Strata solicitar um motor na primeira abertura, selecione **Download the engine**. Em
   **Models**, escolha e baixe um modelo adequado ao computador. Carregue o modelo e mantenha
   o Strata aberto. [Catálogo e requisitos do Strata](https://github.com/Niko1221/Strata/blob/main/docs/MODELS.md)
3. Volte para **Configurações → Preparar IA**. Clique em **Verificar IA no servidor** e confira
   o nome que o servidor anuncia. O Pluma Health verifica as portas locais 47831, 11234 e 8080.
4. Clique em **Preencher funções de texto sem provedor**. Confira a configuração e selecione
   **Salvar provedores de IA**. Os provedores já configurados são preservados.
5. Clique em **Testar no Assistente Clínico** e envie uma mensagem fictícia. A lista de modelos
   indica que o servidor respondeu. A mensagem verifica se o modelo gera texto de fato.

Se o servidor usa outra porta ou exige chave, abra o serviço correspondente, selecione
**Provedor Local** e preencha o endereço com `/v1`, o nome anunciado pelo servidor e a chave
quando necessária. Use o endereço local do computador que roda o Pluma Health.

### Outros recursos locais

Em **Preparar IA**, use **Verificar IA no servidor** e abra **Arquivos detectados no servidor**.
Para usar uma instalação encontrada, escolha **Usar recursos detectados nas funções vazias**,
revise as opções e salve os provedores.
Os comandos abaixo partem da pasta do repositório do Pluma Health no computador da clínica.
Instale o [uv](https://docs.astral.sh/uv/getting-started/installation/) antes de executar um comando.
O instalador do Nemotron também usa o [Git](https://git-scm.com/install/windows).

Para instalar o OCR em CPU, disponível para a leitura de laudos:

```sh
uv run --no-project --python 3.13.16 apps/local-ai/install.py --ocr-only
```

Para instalar o Liquid d1-2B, usado na seleção de escores e prescrições:

```sh
uv run --no-project --python 3.13.16 apps/local-ai/install.py --d1-only
```

No Windows x64, esse comando também instala o runtime CPU do llama.cpp. Nas demais
plataformas, instale um [llama.cpp compatível](https://huggingface.co/LiquidAI/d1-2B-GGUF)
e indique o executável com `PLUMA_LLAMA_SERVER_BIN`. Reinicie o Pluma Health e selecione
**Liquid d1-2B** na função correspondente em **Preparar IA**.

Para instalar também o OpenMed PII, execute o instalador sem `--ocr-only` ou `--d1-only`.
O OpenMed PII usa CUDA quando disponível ou CPU FP32, mantendo o mesmo modelo e a
desidentificação local. A execução em CPU pode ser mais lenta. Para atualizar uma instalação
existente do sidecar, execute o instalador novamente.

Para transcrição com separação de vozes (CUDA BF16 quando disponível ou CPU FP32), execute
`uv run --no-project --python 3.13.16 apps/nemotron/install.py`. Em Provedores de IA, selecione
**NVIDIA Nemotron** em **Transcrição de áudio**. O servidor abre o processo auxiliar ao iniciar a
primeira captura e o encerra junto com o Pluma Health Desktop. O instalador verifica o ambiente PyTorch e extrai
os pesos antes do uso. Execute o instalador novamente se você só tem os arquivos `.nemo`.
A instalação pode usar
`PLUMA_NEMOTRON_DIR` para trocar o diretório padrão. Ao iniciar o aplicativo, use a mesma
variável ou `--nemotron-directory` para indicar esse diretório.

Em hosts com GPU, ao iniciar uma nova captura com o Nemotron descarregado, o servidor aguarda as tarefas de
inferência que usam a GPU, solicita o descarregamento do Strata configurado e verifica a
disponibilidade da reserva de VRAM antes de iniciar o processo auxiliar. A variável
`PLUMA_GPU_HANDOFF_TIMEOUT_MS` ajusta o prazo para a troca, de 30 segundos por padrão
e até 90 segundos. A falta de memória livre aparece como erro ao iniciar a captura.
Se o Strata Desktop estiver usando toda a VRAM, descarregue o Inkling no Strata antes de
iniciar a captura.

O refinamento reutiliza o áudio já processado pelo encoder. Para manter apenas a transcrição
greedy, inicie o servidor com `PLUMA_REFINEMENT_ENABLED=0`. A variável
`PLUMA_FUNNEL1_CONFIG` aceita um objeto JSON com os limiares que deseja ajustar, por exemplo
`{"dTie":0.06}`. Uma configuração inválida registra um erro local e mantém a captura greedy.
O tempo limite de cada decodificação B1 começa quando recebe a reserva de execução. Ao parar a captura, um
limite independente encerra a espera por todos os refinamentos pendentes e conserva os finais
greedy correspondentes.

Com uma sessão clínica autorizada, `GET /api/encounters/:encounterId/audio-review/telemetry`
retorna as contagens dos dois funis, das resoluções e o tempo médio de revisão em milissegundos.
O cofre local mantém esses agregados por atendimento. Para conferir o fluxo com dados sintéticos
e um LLM local configurado, execute `bun run verify:audio-review --ai-url URL --ai-model MODELO`.

Para habilitar Cloud ZDR, o operador cadastra a rota HTTPS, modelo e credencial no servidor.
O modo padrão exige um `deidentifier` local (LLM loopback ou OpenMed PII). O modo texto direto
exige seleção explícita por função e autorização adicional do operador na lista de rotas.
Se a pseudonimização exigida ou a rota falhar, o servidor recusa o envio, sem fallback.
Inferência local não exige OpenMed; a exportação pseudonimizada e revisão de rótulos de
exames na nuvem mantêm seus requisitos de proteção.
[Política de IA e privacidade](ai-privacy.md) · [Segurança e escopo](security-compliance.md)

## Google Agenda

Habilite a API do Google Agenda no projeto do Google Cloud e configure o consentimento de um
cliente OAuth do tipo aplicativo da Web. Registre o endereço exato do retorno OAuth do hub, com
o caminho `/api/integrations/google-calendar/callback`. Use HTTPS para clientes remotos.
Para uso local no mesmo computador, o Google aceita HTTP em loopback com porta fixa. O endereço
precisa ser acessível pelo navegador que abre o consentimento. [Regras de retorno do Google](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation)

Forneça `PLUMA_GOOGLE_CALENDAR_CLIENT_ID`, `PLUMA_GOOGLE_CALENDAR_CLIENT_SECRET` e
`PLUMA_GOOGLE_CALENDAR_REDIRECT_URI` no ambiente de inicialização do servidor ou do processo
Electron. Guarde o segredo no mecanismo de configuração do host. Mantenha o segredo fora da
linha de comando, do repositório e da configuração do Electron.

Abra **Configurações → Integrações → Google Agenda** com um perfil clínico. Autorize no navegador
do sistema. Quando aparecer a confirmação, volte ao Pluma Health, selecione o calendário e salve a
direção da sincronização. O envio requer permissão de escrita no calendário escolhido. Use
**Sincronizar agora** para iniciar imediatamente. O hub também sincroniza em segundo plano quando
o cofre está aberto. A agenda indica horários importados e conflitos de agendamento.

Ao trocar de calendário ou desconectar, o Pluma Health deixa de atualizar os horários já enviados ao
calendário anterior. Para apagar esses horários, use o Google Agenda. Se restaurar um cofre em uma
nova identidade do dispositivo, conecte o Google Agenda novamente.

## Cópias e restauração

Configurações permite gerar, baixar e verificar um snapshot `.plumavault`. Cópias automáticas
guardam somente o arquivo já criptografado; não precisam de uma senha adicional em variável de
ambiente. Em **Configurações → Backup e dados**, combine rotinas por intervalo, após concluir
atendimentos, diariamente em horário e fuso definidos ou no encerramento normal do aplicativo.
Rotinas em atraso são verificadas quando o cofre estiver desbloqueado; disparos simultâneos
podem compartilhar uma cópia. A cópia de encerramento tem limite de 40 segundos e não é garantida
em desligamentos forçados. Cada recuperação usa um snapshot completo e independente.

Configure a pasta principal local e, opcionalmente, até oito pastas adicionais existentes,
inclusive pastas sincronizadas ou unidades externas. As réplicas são verificadas por SHA-256,
e solicitações pendentes ficam registradas no cofre, sendo retomadas sem recriar o snapshot.
A confirmação é da cópia no sistema de arquivos, não da transferência ao serviço de nuvem.
A retenção opcional mantém todas as cópias automáticas das últimas 24 horas, versões diárias,
semanais e mensais configuráveis, além de cópias manuais e de segurança. Só remove artefatos
automáticos autenticados da pasta principal; não limpa réplicas externas, nem cópias com
replicação pendente. A lista de operações históricas pode incluir cópias locais já removidas. Uma restauração exige prévia autenticada, confirmação `RESTAURAR` e cópia de segurança do
estado atual. Qualquer alteração clínica após a prévia exige nova conferência. Após restaurar,
entre novamente. A política de cópias automáticas fica suspensa até revisão pelo administrador.
Envios pelo navegador aceitam até 64 MiB. Para uma cópia maior já publicada no servidor, use "Usar
na restauração" na lista de cópias. Para uma cópia externa maior, use a restauração local com o
Pluma Health Desktop fechado.

Para recuperar em um novo arquivo com o aplicativo fechado, execute o binário do servidor embutido
(`pluma-health` / `pluma-health.exe`):

`pluma-health.exe --restore-source copia.plumavault --restore-as-new --vault recuperacao/novo.plumavault`

Crie uma pasta de destino vazia antes de executar o comando. Cada pasta comporta um único cofre.
Forneça pela entrada padrão um objeto JSON com o campo `passphrase`.
Não coloque senhas nos argumentos, histórico do terminal, arquivos `.env` ou scripts persistentes.

## Recuperação administrativa

1. Feche o Pluma Health Desktop (ou o servidor que usa o cofre).
2. Execute `pluma-health.exe --recover-admin --vault clinic.plumavault --confirm-local-recovery` (ou
   `bun run recover:admin -- --confirm-local-recovery --vault clinic.plumavault` no repositório).
3. Forneça pela entrada padrão um objeto JSON com `recoveryPassphrase`, `email`, `newPassword` e
   `reason`. Use um meio protegido de entrada; não grave as senhas em arquivo nem em comandos do
   histórico.
4. Reabra o Pluma Health Desktop, desbloqueie o cofre e entre com a nova senha.

A operação exige administrador existente, valida a integridade, cria uma cópia de segurança,
revoga sessões e registra a justificativa. Ela nunca exibe a nova senha ou dados clínicos.

O app nunca foi lançado: não há importação de bancos SQLCipher nem de backups legados.
