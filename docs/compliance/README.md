# O que os testes demonstram no Brasil

A [matriz por modalidade](brazil.json) relaciona o requisito a um dispositivo da norma, ao caminho do controle no código e a um cenário executável. O resultado diz o que aconteceu com dados fictícios nesta versão, não se uma clínica, assinatura ou plataforma está homologada.

**Exemplo:** em `rx-sncr`, o teste `simbolica` chama o provedor local: verifica que o rascunho tem identificador **interno** e registro simbólico, que não há número do SNCR e que não há PDF assinado a baixar. Isso sustenta **não suportado**, não “prescrição eletrônica válida”. A dispensa transitória de numeração da linha `rx-ret` aplica-se apenas a RCE/RET, não às Notificações. Ela não muda o que o aplicativo faz.

## Reproduzir na raiz

Com as dependências do lockfile instaladas, Python 3.9+ com a base de fusos IANA e o Bun de `.bun-version` no PATH:

```sh
python3 tooling/check-compliance-test.py
python3 tooling/check-compliance.py
```

O segundo comando executa somente os casos nomeados e exige, no JUnit, o mesmo arquivo e teste, com asserções executadas e sem falhas ou skips. `--inventory` confere apenas os vínculos; **não** é o gate comportamental. Em CI pode-se reaproveitar o JUnit de uma execução Bun completa do **mesmo checkout e job** com `--junit arquivo.xml`; nunca informe um relatório cacheado ou de outro commit. O teste não consulta autoridades pela rede, envia documentos nem assina com um certificado real.

## Atualizar uma modalidade

Edite a linha, anotando o que é exigido e o que o teste não cobre. Em `authority`, associe uma fonte oficial à seção ou artigo; em `controls`, use `caminho#trecho` para apontar o local da implementação. Em `cases`, aponte um teste que **execute** o controle, não um texto que declare conformidade. Um requisito parcial pode citar um teste do subconjunto existente: não o apresente como evidência para a lacuna. Se a regra expira, `reviewBy` é o último dia válido da revisão no fuso de São Paulo; no dia seguinte o gate pede nova conferência da norma. Isso não impede o atendimento no aplicativo.

| Estado da linha       | Significado                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `partial`             | Há controle interno e teste. A limitação descrita continua em aberto.                               |
| `not-supported`       | Essa saída regulada não é fornecida pelo modo descrito; o teste verifica a fronteira do aplicativo. |
| `external-acceptance` | A validação local é sintética. Certificado, credenciamento ou aceite real ficam fora do teste.      |
| `tested-control`      | O comportamento delimitado na linha tem teste. Não é parecer de conformidade.                       |

A matriz não abrange qualquer uso institucional, validação clínica, licenças sanitárias ou todos os deveres do controlador. Para operação, consulte também [segurança](../security-compliance.md), [limites da assinatura](../architecture/vidaas-signing.md) e [guarda e recuperação](../architecture/vault-and-recovery.md).
