# Transcrição em português: entrega e revisão

Uma prévia é descartável; um turno final aceito não é. A captura nativa usa a fila de PCM já existente e encaminha turnos somente para a sessão solicitante. O lote de texto comporta até 128 eventos e 180.000 bytes de JSON, dentro do limite do transporte do hub. Um segmento pode atualizar a própria prévia; sob pressão, prévias cedem espaço aos finais e refinamentos. Se um novo final não couber, a resposta terminal entrega o prefixo já aceito com `incomplete: true`. O hub preserva esses turnos no cofre, informa que a transcrição não terminou e não usa aquela conclusão parcial para iniciar propostas automáticas. No hub, um gravador lento não bloqueia os demais: se esgotar sua própria fila, ele preserva o prefixo e termina com o mesmo aviso de transcrição incompleta. O remetente só retira o lote de turnos quando admite o quadro de PCM; se a fila do transporte estiver cheia, o encerramento ainda pode entregar o prefixo. Cancelamento e perda de autorização não concedem acesso para recuperar texto.

Cada fluxo tem a própria janela de refinamento: até 64 finais e 131.072 unidades UTF-16 de texto. A saída inicial já ocorreu; expirar da janela só impede aplicar um refinamento tardio. O registro em memória guarda, no máximo, 128 revisões provisórias e 32.768 referências de finais por gravação, não outro prontuário textual. Esgotar o limite de finais interrompe explicitamente a transcrição; os fatos consolidados continuam no cofre. A revisão acústica precisa corresponder a paciente, atendimento, fluxo, segmento, revisão e tempos. A identificação posterior de voz não substitui uma decisão humana já registrada. Em caso de conflito entre dispositivos, o ancestral comum não serve como fonte para refinar nem identificar o falante. Um identificador acústico não significa “paciente” nem “médico”.

Nos dois clientes, uma dúvida acústica remete ao trecho de origem, com alternativas somente se existirem. O médico confirma, troca por alternativa, edita ou descarta no fluxo de revisão já autorizado. O intervalo de revisão é medido com relógio monotônico, não como diferença de relógio civil. A evidência e a decisão permanecem distinguíveis.

## Executar o replay textual

Na raiz, sem serviço de IA, rede ou gravação:

```sh
bun tooling/ai-e2e/transcript-ptbr.ts quality/fixtures/transcription/pt-br-text-replay.json
bun test tooling/ai-e2e/transcript-ptbr.test.ts
```

O JSON versionado traz oito famílias fictícias, quinze turnos de referência e erros **injetados**. “Ruído” e “sobreposição” são condições anotadas, não perturbações acústicas reproduzidas. O resultado testa o avaliador e o transporte; **não mede acurácia de ASR, efeito clínico ou atraso de microfone**. O único PCM usado no teste de transporte é o fixture existente; seu conteúdo não é o gabarito desses casos. O relatório não contém o texto dos turnos.

Para avaliar novas hipóteses autorizadas, produza um arquivo local no mesmo formato (ver `transcriptReplaySchema`); processe separadamente os estágios `final`, `refined` e `reviewed`. Os IDs de turno exigem alinhamento prévio explícito dentro do mesmo caso; não tentamos descobrir correspondência entre duas conversas. O rótulo do papel é separado do ID de voz acústica. Use `unknown` ou `null` para informação ausente. Os tempos devem usar a mesma origem monotônica em milissegundos; `fixture` identifica tempos simulados. Não envie exportações clínicas a serviços externos.

- WER micro agrega edições/palavras; WER macro dá o mesmo peso a cada caso com referência não vazia. cpWER usa permutações de IDs de voz; casos com IDs acústicos ausentes ficam fora desse denominador. A troca de papel conhecido é medida à parte. Um denominador zero produz `null`.
- Para cada slot crítico, o gabarito fornece categoria, citação e índice de ocorrência (base zero) **no turno referente**. Números decimais, unidades e comparadores não são descartados. Dois desempates de distância mínima delimitam a leitura: se divergem sobre a classificação, o contador é “ambíguo”. Não é um reconhecedor semântico; sinônimos não anotados podem contar como erro. Inserções na fronteira pertencem ao token à direita (no final, ao último). Não some slots sobrepostos como se fossem pacientes ou casos independentes.
- O relatório distingue substituição, omissão e abstenção; contabiliza turnos extras e tokens nesses turnos. Alerta usa intervalos semiabertos de tokens do texto observado; um ponto vazio pode sinalizar omissão. Precisão/recall referem-se **a slots com referência e marcação avaliáveis**, não a todos os alertas do áudio. `null` é marcação indisponível, `[]` é ausência observada de alertas. Confiança desconhecida não vira zero.
- Atraso de finalização é disponibilidade do primeiro final menos fim do turno. Atraso pós-final é disponibilidade do estágio escolhido menos disponibilidade do primeiro final. O p50/p95 usa posto mais próximo superior; turnos omitidos ou abstidos não recebem tempos inventados. Para alegar latência real, colete `monotonic-observed` da execução e informe equipamento/amostra. O replay incluído não o faz.

A validação acústica de reconhecimento requer áudio anotado, modelo e autorização próprios; não é disparada por esse comando. Avaliação reservada das propostas de Scribe e da política de saída tem corpus e denominadores separados.
