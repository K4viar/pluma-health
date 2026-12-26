# O que comprova um uso clínico de IA?

Uma resposta exibida não é uma anotação gravada. No Scribe, há três momentos distintos:

1. **Geração**: o host registra a consulta, o paciente, o profissional, a base da nota, a versão das fontes e a origem. `sources` significa organização de fontes, não execução de um modelo. Para `model`, o identificador disponível é o modelo **configurado**; se desconhecido, fica nulo. Não é um atestado do provedor.
2. **Decisão**: o profissional aceita, edita ou rejeita afirmações individuais. A requisição não escolhe autor, fontes nem status. O host confere a sessão, a escolha vigente de IA, a revisão da consulta, as fontes e a sala colaborativa. A rejeição isolada é `reviewed_only`; a aceitação ou edição é `draft_only`. A fonte citada fundamenta a **proposta original**, não a nova redação profissional. Repetir a requisição idêntica devolve o comprovante histórico, sem reaplicar texto.
3. **Gravação**: apenas ao salvar a nota pelo snapshot Yjs, na mesma transação, o host pode vincular a decisão à revisão clínica exata e ao digest dos bytes do snapshot gravado. Os parágrafos aceitos devem estar sob o título de seção correto, na ordem e com as marcas e o conteúdo esperados, sem texto preexistente, ambiguidades nem mudanças de contexto. Se a conferência falha, a anotação manual pode ser salva, mas o comprovante não passa a `recorded`. O histórico de revisão permanece; só usos gravados entram em `recordedScribeUses` na exportação, sem os itens rejeitados. Um campo de modelo semântico preenchido dentro de um parágrafo não carrega essa prova de destino: pode ser salvo como texto, mas o comprovante continua em rascunho. Um novo salvamento não reescreve a atribuição histórica.

Um autosave do editor pode avançar a revisão privada sem mudar o conteúdo clínico revisado. Para aceitar esse caso, o host verifica **todas** as revisões privadas desde a decisão: devem ser anexos consecutivos da mesma sala que preservem o formulário e a sequência original da nota. O título da seção, o texto marcado e os vínculos clínicos continuam obrigatórios. Alterar um dado clínico, apagar ou substituir conteúdo de origem não é um simples autosave, mesmo se o dado for revertido depois.

O comprovante contém identificadores, digests e tipos de fonte, não prompts, áudio, nem cópias do texto proposto/rejeitado. O cofre mantém a autoria e as revisões. Isso não equivale a assinatura digital, dispensa de revisão médica ou certificação normativa.

| Fluxo | Evidência disponível e limite |
|---|---|
| Scribe com consulta informada | Geração, revisão por afirmação e revisão efetivamente gravada são eventos diferentes. |
| Escore | A proposta não é resultado aceito. A aprovação verifica entradas/fontes e guarda o fato de escore, com instrumento e versão. Sem segundo recibo Scribe. |
| Prescrição sugerida | A sugestão precisa de revisão e registro no fluxo documental. Vínculo à proposta e revisão não equivalem a dispensação ou assinatura. |
| OCR / laboratório | O resultado de leitura não é exame registrado. O dado confirmado conserva sua origem documental. OCR determinístico não é contado como modelo generativo. |
| Síntese longitudinal e consulta de retorno | Exibir síntese ou contexto não grava uma evolução. Consultar as fontes e revisões do fluxo correspondente. |
| Conversa com o assistente | Histórico da conversa não comprova aplicação em nota, prescrição ou escore. |
| Transcrição e revisão acústica | Um trecho final e sua revisão profissional continuam fontes distintas da aprovação de uma afirmação. Transcrever não atesta gravação de uma nota. |
