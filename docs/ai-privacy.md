# IA, privacidade e transparência

Política técnica da versão em desenvolvimento — 8 de dezembro de 2026.
Não é certificação, parecer jurídico nem autorização de uso de um fornecedor específico.

## Como os dados são processados

| Modalidade                                                      | Política                                                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Inferência integralmente local no host confiável                | Não exige detector de PII; cofre, permissões e revisão clínica continuam aplicáveis.                             |
| Servidor privado da clínica                                     | Mesma regra se o motor é executado no próprio host confiável; não rotular endpoints externos como locais.        |
| Texto em nuvem ZDR                                              | Pseudonimização reversível local por padrão; texto direto somente por opção explícita e autorização do operador. |
| Provedor com retenção, treinamento ou garantias não verificadas | Não suportado para dados clínicos pela rota atual. Não há fallback automático.                                   |
| Pluma Cloud                                                     | Provedor definitivo ainda não escolhido. Não utilizar dados reais no ambiente de testes.                         |

OpenMed PII é uma proteção opcional conforme a rota, não um requisito de instalação
para uso local. A pseudonimização não garante anonimização, pois o contexto
clínico também pode identificar alguém. O mapa de substituições permanece em memória.
Áudio/STT e OCR seguem seus fluxos locais existentes. Exportação pseudonimizada
de caso e revisão de rótulos de laudos na nuvem continuam a exigir proteção própria.
Não enviar identificadores estruturados sem necessidade; inserir dados cadastrais
no documento final localmente sempre que possível. Não prometer que o detector
encontre todos os identificadores.

## Configuração de texto remoto

O médico seleciona a proteção por função de IA nas configurações Web/Android.
A opção padrão nas configurações grava `requireDeidentification: true`. O campo é obrigatório na API. O valor
`false` permite texto direto apenas se a entrada em `PLUMA_ZDR_ALLOWLIST`
autorizar de forma inequívoca o mesmo modelo, endpoint, provedor e referência de credencial por
`directTextCredentialRef`. O operador deve restringir a lista a rotas realmente
verificadas e manter a pseudonimização quando o objetivo não exige identificadores.
A função Scribe também é usada pelo assistente; a opção por função não distingue
automaticamente chat de documentação. Não habilite texto direto nessa função se
algum dos seus usos não puder receber dados identificáveis.

Exemplo fictício, sem credenciais nem fornecedor real:

```json
[
  {
    "id": "clinical-example",
    "providerId": "example",
    "baseUrl": "https://inference.example.invalid/v1",
    "models": ["example-model"],
    "directTextCredentialRef": "EXAMPLE"
  }
]
```

A referência só deve ser acrescentada após verificar finalidade, necessidade,
base legal, termos de tratamento (incluindo subprocessadores), retenção,
treinamento, segurança e mecanismo de transferência internacional, se aplicável.
ZDR é uma política de retenção, não uma autorização jurídica. As regras específicas
de OpenRouter, incluindo guardrail estrito e endpoints autorizados, permanecem.
As rotas aceitam texto autorizado, sem anexos, ferramentas externas ou parâmetros
arbitrários do chamador. Falhas não autorizam downgrade de proteção.
Nenhum provedor novo é habilitado por esta política.

### Quando um envio é interrompido

Uma consulta ativa sem escolha registrada ou com recusa não autoriza o assistente
a ler os mesmos dados em uma conversa vinculada apenas ao paciente. Ao retirar a
permissão, encerrar a sessão ou mudar a rota de IA, inicie um novo pedido se precisar
tentar outra vez. Restaurar a configuração anterior não reativa um pedido em fila.
A revogação bloqueia novos envios; não recolhe bytes que o destinatário já recebeu.
Uma resposta tardia não deve aparecer como uma nova mensagem nem ser gravada no prontuário.

Se o Scribe local falhar, o Pluma não seleciona a nuvem por conta própria.
O extrator de campos de escores pode reutilizar o Scribe **local** sem configuração
própria, mas precisa de uma rota explícita para usar a nuvem. O refinamento opcional de
rótulos de exames usa IA local ou uma rota pseudonimizada; mesmo que a opção geral de
texto direto esteja habilitada, ela não se aplica ao refinamento de rótulos. O pedido
contém os rótulos selecionados e o catálogo de classificação, não a imagem nem o laudo inteiro.

O teste funcional `apps/server/bun-test/ai-policy-destination.test.ts` compara o que
chega ao motor local e ao transporte remoto simulado usando o SDK real. Ele também
verifica os casos permitidos: negar todo envio não satisfaz o teste. Os marcadores
são fictícios e nenhum fornecedor é contatado. Isso não comprova cobertura de todos
os identificadores nem a política de retenção de um serviço externo.

## Uso clínico responsável

Em uso hospedado, um modelo no mesmo servidor que o hub não é inferência no dispositivo do médico; a transferência ao hub continua sendo tratamento de dados.

O médico mantém a decisão final e deve revisar propostas antes de gravar,
prescrever ou utilizar uma recomendação. O paciente deve ser informado sobre
o uso de IA e sua finalidade, inclusive processamento externo quando pertinente;
a recusa deve ser respeitada sem prejuízo do atendimento. O profissional pode
desativar as funções de IA e deve registrar no prontuário o uso da IA quando apoiar
decisões médicas. O produto não substitui julgamento clínico nem garante acurácia.
As instituições médicas devem avaliar riscos por funcionalidade e contexto de implantação e informar a categoria ao usuário, conforme arts. 12 e 13; o enquadramento
Anvisa de módulos de decisão clínica deve ser avaliado antes da comercialização.

No uso local o médico/clínica determina finalidades e configura as integrações.
No serviço hospedado, as responsabilidades e condições de tratamento clínico
deverão ser definidas em contrato antes da operação. O site comercial trata
dados de conta e cobrança, não prontuários. Solicitações relativas a prontuários
locais devem ser encaminhadas ao respectivo controlador.

### Atendimento sem IA

O atendimento começa sem IA, sem exigir uma escolha para atender manualmente.
Para habilitar a IA, o profissional precisa registrar **Paciente informado sobre o uso de IA**
naquela consulta. Consultas antigas sem escolha registrada continuam sem IA.
A conclusão encerra a autorização de IA deste atendimento. Se ele for reaberto,
a recusa ou o modo manual permanecem registrados; para retomar a IA é necessário
registrar uma nova escolha explícita, sem reativar sessões ou propostas anteriores.
**Atender sem IA** e
**Paciente recusou o uso de IA** desativam as propostas, a transcrição, o
assistente contextual e a leitura de laudos vinculados a essa consulta. A
digitação, os registros, a prescrição e os pedidos continuam disponíveis. A
escolha não altera consultas futuras e não apaga registros anteriores.
A troca impede novos inícios de captura e recusa novos quadros de áudio
enviados ao servidor. Não apaga dados já registrados ou processados.

Quando houver uso relevante, registre a informação ao paciente e descreva
em **Como a IA apoiou a decisão médica** somente o que efetivamente ocorreu.
A escolha é escrita no prontuário com o histórico do atendimento. Não é um
termo de autorização para gravar ou arquivar áudio, não revoga dados já
processados, nem controla ferramentas usadas fora daquela consulta.

### Orientações práticas para o consultório

Exemplo de informação ao paciente, a adaptar à configuração efetiva:
"Uso uma ferramenta de IA para ajudar a organizar as informações desta consulta.
Eu reviso o resultado e continuo responsável pelas decisões. Posso realizar
o atendimento sem a ferramenta se você preferir."

Quando a IA apoiar a decisão médica, o profissional deve registrar no prontuário
a ferramenta, a finalidade e a revisão realizada, sem acrescentar dados
desnecessários. Exemplo: "Consulta com apoio do Pluma Health para organização
do registro e apoio à decisão; informações e propostas revisadas pelo médico."
São exemplos de texto, não um termo de consentimento universal ou um registro
automático pelo aplicativo.

## Referências oficiais

- [Resolução CFM 2.454/2026](https://sistemas.cfm.org.br/normas/visualizar/resolucoes/BR/2026/2454), especialmente arts. 4–6 e 11 e anexos II–III.
- [LGPD, Lei 13.709/2018](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm), arts. 6, 11, 12, 33 e 46.
- [Resolução CD/ANPD 19/2024](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024).
- [Anvisa — software como dispositivo médico](https://www.gov.br/anvisa/pt-br/assuntos/noticias-anvisa/2022/software-como-dispositivo-medico-perguntas-e-respostas/).

A escolha de ZDR e pseudonimização por padrão é política do Pluma, não uma
exigência universal de uso de um detector de PII em toda inferência pelo CFM.

## Referências de mercado (não normativas)

A [nota técnica da Voa Health](https://voa.health/nota-tecnica-cfm) distingue
controles do produto e deveres do profissional. A
[política da Oasis Med](https://oasismed.com.br/politica-de-privacidade)
diferencia os fluxos de pseudonimização conforme a finalidade. São declarações
públicas dos fornecedores, não certificações nem prova independente de seu
funcionamento. Consultadas em 8 de dezembro de 2026.
