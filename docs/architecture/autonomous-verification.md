# Verificação autônoma de estado e UI

A primeira camada roda em `bun run test` e `bun run verify`. O fast-check gera dados a partir dos contratos e intercala operações assíncronas sobre os componentes reais. Os modelos comparam o estado observado de conexões, prontuários, documentos Yjs e calculadoras com o estado esperado após cada operação.

A segunda camada gera a Clínica Caótica. A seed determina os casos clínicos sintéticos, incluindo homônimos com CPFs distintos, consultas e alertas de prescrição. O seeder monta o cofre pelas APIs nativas, fecha o arquivo e conserva um template por seed durante o processo. Cada execução trabalha em uma cópia privada. O cofre mantém a criptografia, a aleatoriedade de chaves e o custo normal de autenticação.

A terceira camada usa Chromium com a aplicação web compilada e o servidor nativo em porta efêmera. No Playwright, um modelo fast-check dirige navegação, edição e falhas transitórias de rede. Os oráculos comparam identidade do paciente, foco e dimensões nos três viewports e nos dois temas. O Bombadil explora uma sessão autenticada com ações permitidas e avalia propriedades temporais de layout, identidade, diálogos, emissão de prescrições e erros de execução. A exploração comprova a renderização do prontuário, da agenda e do MedCalc no trace. As verificações executam localmente, sem inferência por LLM ou VLM.

O resumo do Bombadil registra em `blockedRxObserved` se o trace encontrou uma proposta bloqueada na tela. Essa proposta é efêmera e sua geração pela interface chama o seletor de IA. O seeder verifica o bloqueio do cenário de alergia diretamente no motor determinístico. A regra temporal verifica o botão em qualquer card bloqueado que aparecer.

## Execução local

Use o Bun indicado em `.bun-version` e o toolchain Lean de `formal/medcalc-lean/lean-toolchain`. O binário distribuído do Bombadil funciona em Linux x64/ARM64 e macOS ARM64.

```sh
bun install --frozen-lockfile
bun x playwright install --with-deps chromium
(cd formal/medcalc-lean && lake build medcalc_native)
bun run --filter @pluma/web build
bun run test:explore
```

Para conservar uma clínica, use um diretório vazio. O runner abre uma cópia e exige o manifesto adjacente ao arquivo.

```sh
bun run seed:chaotic -- --seed 42 --out /tmp/pluma-clinica-42
bun run test:bombadil -- --vault /tmp/pluma-clinica-42/clinic.plumavault --duration 30 --viewport mobile
```

## Diagnóstico e reprodução

- **Propriedades em memória.** Copie a seed do erro e rode o arquivo indicado com `PLUMA_PBT_SEED=42 PLUMA_PBT_RUNS=50 bun test caminho/do/arquivo.property.test.ts`. A mensagem do fast-check inclui o contraexemplo reduzido e o caminho de shrinking.
- **Modelo de UI.** Use os valores registrados na execução, por exemplo `PLUMA_FUZZ_SEED=42 PLUMA_FUZZ_RUNS=5 PLUMA_FUZZ_MAX_COMMANDS=20 bun run test:fuzz-ui`. Em caso de falha, consulte os comandos reduzidos, o viewport e o tema em `output/fuzz-ui/`. Abra o trace com `bun x playwright show-trace output/fuzz-ui/trace.zip`.
- **Bombadil.** `bun run test:bombadil -- --seed 42 --duration 30` seleciona a clínica. Cada rodada grava um diretório em `output/bombadil/` com a contagem de estados, transições de rota e cabeçalhos observados. Para ver a ação, o screenshot e os valores da propriedade violada, rode `bun x bombadil browser inspect "$RUN/trace.bin"`, com `RUN` apontando para esse diretório. A reprodução de ações usa o trace e a clínica preservada com os mesmos identificadores. Rode `bun run test:bombadil -- --vault "$RUN/replay-clinic/clinic.plumavault" --reproduce "$RUN/trace.bin"`, mantendo o viewport original. O driver sinaliza divergência quando a temporização muda.
- **CI.** O workflow *Autonomous UI verification* executa toda segunda-feira e aceita uma execução manual com seed, duração e número de rodadas. Em caso de falha, os artefatos conservam as evidências por sete dias.

## Clínica de carga e latência da interface

Gere uma clínica longitudinal sintética usando um diretório novo. O gerador usa o motor Lean nativo da instalação de desenvolvimento para registrar um escore conferido e usa o cofre com a criptografia e as revisões normais. O progresso vai para stderr. O gerador confere o inventário na conexão que gravou os prontuários e publica o manifesto após fechar o cofre. Isso preserva a primeira abertura do arquivo concluído para o ensaio do Electron. Se a conferência for interrompida depois da gravação dos 2.000 prontuários, execute `bun run seed:stress -- --verify <diretório>` para retomá-la a partir de `stress-pending.json`. A base, a chave de recuperação de teste e os arquivos de áudio ficam juntos em uma pasta privada dentro de `output/`.

```sh
bun run seed:stress -- --out output/performance/clinica-complexa-2000
bun run perf:unlock -- --vault output/performance/clinica-complexa-2000/clinic.plumavault --executable /caminho/para/o/executavel-empacotado --first-open --cold-files --with-login --out output/performance/abertura.json
bun run perf:ui -- --vault output/performance/clinica-complexa-2000/clinic.plumavault --executable /caminho/para/o/executavel-empacotado --clients 1 --out output/performance/interface-1.json
bun run perf:ui -- --vault output/performance/clinica-complexa-2000/clinic.plumavault --executable /caminho/para/o/executavel-empacotado --clients 5 --out output/performance/interface-5.json
```

Cada execução usa uma cópia descartável ao lado do diretório do cofre exportado, no mesmo sistema de arquivos. Os arquivos de mídia durável estão no SQLite e os áudios recentes têm arquivos cifrados adjacentes e expiração. Gere uma nova exportação para medir gravações recentes depois da expiração. O inventário em `inventory.json` traz os totais lidos do cofre e o mínimo de registros encontrado por paciente. Os áudios são sintéticos, em PCM mono de 16 kHz, com falas em português geradas por síntese de voz.

O orçamento de abertura é **máximo de 5.000 ms em cada tentativa**. Com `--first-open`, cada rodada recebe uma cópia da clínica publicada, um perfil vazio e um novo processo Electron. O ensaio exige a ausência de um arquivo externo `.verified` e mede até o perfil sintético ficar visível após a confirmação do servidor. Aplica o teto tanto ao tempo desde o clique em “Abrir cofre” quanto ao tempo desde o lançamento do aplicativo, incluindo o preenchimento automático da senha. No Linux, `--cold-files` usa `fadvise` e `fincore` para exigir zero páginas residentes dos arquivos da cópia antes do lançamento. Com `--with-login`, o relatório registra o tempo entre enviar a senha do perfil, conseguir digitar no painel e encontrar o paciente correto. Para medir sessões sucessivas, use `--same-clinic` em outro ensaio. Cada processo volta a abrir a mesma cópia e o teste confere a renovação da prova dentro do arquivo após cada fechamento.

O orçamento é **p95 ≤ 50 ms por ação, até o primeiro retorno visual do clique**. O roteiro observa o estado esperado na tela e confirma sua presença em dois quadros consecutivos. O resultado é uma aproximação da pintura. O relatório identifica as ações exercitadas, a primeira amostra e todas as repetições. O percentil usa a posição `ceil(0,95 × N)` nos tempos ordenados, sem descartar a primeira visita. A busca termina quando o resultado correto aparece. O tempo HTTP da mesma requisição também é registrado. O botão Atender é exercitado em pacientes distintos sem consulta em andamento. A aceitação de texto no editor é medida tanto ao iniciar a consulta quanto ao reabrir a aba Consulta de um atendimento ativo. Ao sair de uma evolução recém-editada para Cadastro, o teste mede tanto o aviso de proteção do rascunho quanto a disponibilidade do campo com o nome do paciente. O desbloqueio também tem um tempo próprio. O comando sai com erro se uma ação ultrapassar o orçamento, se a jornada não tiver todas as amostras ou se ocorrer erro. O relatório mede a abertura inicial do diretório antes dos cliques. No modo de cinco clientes, quatro sessões HTTP autenticadas fazem buscas contínuas a partir do momento em que o diretório está pronto. O operador em primeiro plano usa a navegação do aplicativo para ir ao painel e ao prontuário. Falhas de requisição durante as ações ficam identificadas pela etapa. Use relatórios novos a cada execução.

No Linux, `bun run perf:ram -- --pid <PID principal do Electron> --out <novo CSV>` registra o PSS da árvore de processos em MB decimais a cada dois segundos. O PSS distribui as páginas compartilhadas entre os processos que as usam. O coletor acompanha também o servidor e os filhos iniciados durante o ensaio e termina quando o processo principal sai. O comando de interface informa o PID; para um ensaio em andamento, inicie o coletor em outro terminal.
