# Revisão de documentos clínicos

A revisão canônica separa três decisões: registrar no prontuário, preparar uma via em papel e preparar um candidato eletrônico. Não confunda nenhuma delas com uma assinatura já verificada.

## Fluxo

1. O editor identifica o paciente, o atendimento ativo (ou a justificativa para registro fora de atendimento), a revisão do rascunho privado e o documento anterior, quando houver.
2. O servidor prepara uma revisão do conteúdo normalizado, finalidade, emitente, identidade revisada, layout, fontes clínicas, regime farmacológico e alertas. Um bloqueio não oferece autorização para prosseguir.
3. O médico confere o conteúdo e, para alertas que admitem decisão clínica, declara o conjunto exato de alertas e o motivo. A alteração de documento existente exige motivo próprio.
4. A confirmação leva apenas o identificador da revisão, a decisão e o identificador idempotente da requisição. O servidor verifica novamente a sessão, as revisões e os elementos clínicos antes de transacionar a emissão e o consumo do rascunho correspondente.

O identificador de revisão é temporário, restrito à sessão e ao cofre; não é um documento. A confirmação idempotente retorna o registro e a revisão exata já gravados, mesmo se uma nova alteração tiver ocorrido depois. Uma revisão preparada por outro usuário, paciente ou contexto não permite emissão. A perda de conectividade ou alteração da consulta não dá licença para contornar a revisão.

## Autor e identidade

O perfil profissional informa nome, CRM/UF, RQE quando aplicável e contato/endereço. Documentos formais exigem conferência explícita da identidade oficial e CPF do paciente/interessado e representante legal, quando aplicável. A finalidade de acompanhante mantém o paciente e o acompanhante como sujeitos distintos. O conteúdo aprovado conserva os dados e fontes revisados naquele momento. Correções posteriores no cadastro não reescrevem a versão anterior. O sistema não consulta cadastro profissional nem valida fisicamente a identidade declarada.

Registros anteriores sem snapshot adequado permanecem legíveis como históricos. Não se preenche retrospectivamente identidade ou assinatura inexistente. A revisão de conteúdo, alteração, aprovação clínica e assinatura criptográfica são eventos distintos.

## Limites de saída e segurança

- **Registro interno**: não é documento apto à dispensação ou atestado formal. Medicamentos desconhecidos podem ser registrados para seguimento, com alerta explícito de cobertura incompleta quando aplicável. Bloqueios clínicos não são ignorados.
- **Papel**: exige revisão formal e modalidade compatível, inclusive classificação conhecida da receita. A impressão não constitui assinatura ICP-Brasil.
- **Candidato eletrônico**: a revisão não é assinatura. A assinatura utiliza os bytes preparados pelo servidor para a revisão vigente e o profissional autorizado. Entregar o original arquivado, junto do P7S quando a assinatura for destacada; nunca uma reimpressão como se fosse o original assinado.

O prontuário e seus arquivos originais continuam disponíveis para consulta e exportação governada. A classificação conservadora impede a aproximação de formatos sujeitos a controle ou retenção por meio de uma receita comum. O simulador SNCR não obtém números oficiais, não dispensa medicamentos e não conecta a Anvisa.

A [matriz brasileira](../compliance/brazil.json) documenta a autoridade, testes e limites de cada controle. Consulte também [catálogo e segurança](medication-catalog.md), [SNCR offline](sncr-offline.md) e [assinatura](vidaas-signing.md). Nenhum teste sintético comprova homologação, validade de uma assinatura real, habilitação profissional ou aceitação em farmácia.
