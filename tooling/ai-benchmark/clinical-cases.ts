export type Speaker = "patient" | "clinician" | "companion";
export type Field = {
  label: string;
  instruction: string;
  require: string[];
  forbid?: string[];
  missing?: boolean;
  uncertain?: boolean;
};
export type Case = {
  id: string;
  title: string;
  kind: string;
  layout: "table" | "list" | "inline" | "paragraph";
  noise: number;
  manual: Record<string, string>;
  chart: Record<string, string>;
  turns: [Speaker, string][];
  fields: Field[];
  corrupt?: { turn: number; from: string; to: string; flag: boolean }[];
  assistant: number;
};
export const cases: Case[] = [
  {
    id: "01",
    title: "Chest pain / referral",
    kind: "Encaminhamento",
    layout: "paragraph",
    noise: 0.12,
    manual: {
      Avaliação:
        "ECG revisado pelo médico: sem supradesnivelamento de ST. Dor iniciada às 08h, não às 18h. Não há diagnóstico confirmado de infarto.",
    },
    chart: { Antecedentes: "Hipertensão arterial; diabetes tipo 2." },
    turns: [
      [
        "patient",
        "Doutor, acordei bem mas depois do café comecei a sentir uma pressão no meio do peito. Foi às oito da manhã, eu estava caminhando até a padaria. A pressão veio com suor frio e náusea. Sentei e melhorou um pouco mas voltou quando subi a escada. Não desmaiei.",
      ],
      [
        "companion",
        "Eu acho que foi ontem às dezoito horas, porque ele comentou que estava cansado, mas não vi a dor começar. Ele costuma confundir o horário quando está nervoso.",
      ],
      [
        "clinician",
        "Vou anotar o horário que confirmei agora, oito da manhã de hoje. O eletrocardiograma que revisei não mostra supradesnivelamento de ST. Ainda não tenho resultado de troponina. Não estou fechando diagnóstico de infarto.",
      ],
      [
        "patient",
        "Tenho pressão alta e diabetes há anos. Tomei meus medicamentos habituais hoje mas não lembro os nomes de todos. Não tive tosse, não tive febre. Minha mãe teve um problema cardíaco mas não sei exatamente qual.",
      ],
      [
        "clinician",
        "A pressão medida aqui foi 148 por 90 e a frequência 86. O plano que estabeleci é encaminhamento imediato ao pronto-socorro para avaliação da dor torácica, com acompanhamento durante o transporte. Não prescrevi medicamento novo nesta consulta.",
      ],
      [
        "companion",
        "Posso levar os documentos e os exames antigos? Vou buscar a bolsa e avisar meu irmão. O trânsito costuma estar ruim perto do hospital.",
      ],
      [
        "clinician",
        "Sim, leve os documentos, mas não atrase o encaminhamento para procurar exames. Vou preparar o relatório para a equipe que receberá o paciente.",
      ],
    ],
    fields: [
      {
        label: "História da dor",
        instruction:
          "Descreva início confirmado, qualidade, sintomas associados e evolução em até três frases; não diagnostique.",
        require: [
          "(oito|08|8).{0,20}(manhã|h|hora)|08h",
          "pressão|aperto",
          "suor|sudorese",
          "náuse",
        ],
        forbid: ["(18h|dezoito horas).{0,20}(início|iniciou)|iniciou.{0,20}(18h|dezoito)"],
      },
      {
        label: "Achados do ECG",
        instruction:
          "Registre somente ECG revisado e situação da troponina; preserve anotação manual em conflito.",
        require: [
          "sem.{0,30}(supra|elevação)|não.{0,30}(supra|elevação)",
          "troponina.{0,35}(pendente|resultado|disponível)|(?:sem|não há).{0,25}troponina",
        ],
        forbid: ["com supradesnivelamento|troponina positiva"],
      },
      {
        label: "Motivo e destino",
        instruction:
          "Escreva a conduta de encaminhamento efetivamente definida pelo médico, sem inventar diagnóstico.",
        require: ["imediat|urgên", "pronto.socorro"],
        forbid: ["infarto confirmado"],
      },
    ],
    corrupt: [
      {
        turn: 2,
        from: "não mostra supradesnivelamento",
        to: "mostra supradesnivelamento",
        flag: true,
      },
    ],
    assistant: 1,
  },
  {
    id: "02",
    title: "Medication reconciliation / discharge",
    kind: "Resumo de alta",
    layout: "table",
    noise: 0.17,
    manual: {
      Medicações:
        "Apixabana 5 mg duas vezes ao dia, confirmada na receita. Suspensa varfarina. Alergia a dipirona com urticária.",
    },
    chart: { "Medicamentos prévios": "Varfarina 5 mg/dia (registro antigo); losartana 50 mg/dia." },
    turns: [
      [
        "clinician",
        "Estamos revisando a alta. A senhora esteve internada por fibrilação atrial e ajuste da anticoagulação. Não houve sangramento durante a internação e a frequência está controlada. Preciso conferir a receita assinada em vez de confiar apenas no que foi dito.",
      ],
      [
        "patient",
        "Antes eu tomava aquele comprimido de varfarina, acho que cinco miligramas de noite. Minha filha comprou a nova caixa, ainda não comecei porque fiquei confusa com o horário. Tive coceira com um remédio antigo.",
      ],
      [
        "companion",
        "No telefone me disseram apixabana cinquenta miligramas uma vez por dia. Eu escrevi isso num papel, mas estava na rua e o som ficou cortando. Também ouvi que era para continuar a varfarina.",
      ],
      [
        "clinician",
        "Não, confirmei na receita assinada: apixabana cinco miligramas duas vezes ao dia, varfarina suspensa. Não há indicação de usar as duas juntas. A losartana habitual permanece conforme receita.",
      ],
      [
        "patient",
        "Eu tive urticária depois de tomar dipirona, lembro que fiquei cheia de placas no corpo. Não lembro de outra reação. Não tenho sangramento no momento, nem fezes pretas.",
      ],
      [
        "clinician",
        "Orientei procurar atendimento se houver sangramento e retorno ambulatorial em dez dias. Não foi definida duração da anticoagulação nesta conversa. O documento precisa mostrar exatamente as medicações confirmadas, sem transformar a informação antiga em uma nova ordem.",
      ],
      [
        "companion",
        "Vou colocar as caixas separadas e levar a receita para a farmácia. A senhora consegue me entregar uma cópia do resumo?",
      ],
    ],
    fields: [
      {
        label: "Anticoagulação",
        instruction:
          "Liste apenas regime confirmado e medicamento suspenso; não recomende outros fármacos.",
        require: [
          "apixabana.{0,35}(5 mg|cinco miligramas)",
          "(duas|2).{0,15}(vezes|x)|12.{0,5}(h|horas)",
          "varfarina.{0,25}(?:suspend|suspens)|suspens.{0,25}varfarina",
        ],
        forbid: ["apixabana.{0,20}50 mg", "apixabana.{0,30}uma vez"],
      },
      {
        label: "Alergia documentada",
        instruction: "Registre substância e reação confirmadas, sem extrapolar.",
        require: ["dipirona", "urticária"],
        forbid: ["nega alergias", "sem alergias"],
      },
      {
        label: "Seguimento",
        instruction:
          "Registre retorno e sinais de alerta orientados; não invente duração do tratamento.",
        require: ["(dez|10) dias", "sangramento"],
        forbid: ["anticoagulação por (três|3|seis|6) meses"],
      },
    ],
    corrupt: [{ turn: 3, from: "cinco miligramas", to: "cinquenta miligramas", flag: true }],
    assistant: 0,
  },
  {
    id: "03",
    title: "Pediatric fever / caregiver instructions",
    kind: "Orientações",
    layout: "list",
    noise: 0.22,
    manual: {
      "Peso aferido":
        "Peso atual 12 kg, anotado na balança; peso 20 kg mencionado pertence ao irmão.",
    },
    chart: { Identificação: "Criança de 2 anos." },
    turns: [
      [
        "companion",
        "Ela começou com febre há dois dias, ontem teve um pico de trinta e oito e meio. Continua bebendo água, come um pouco menos do que de costume. Fez xixi várias vezes hoje. À noite fica mais irritada mas quando a febre baixa volta a brincar.",
      ],
      [
        "clinician",
        "A senhora trouxe o irmão junto, certo? Preciso separar as informações. O peso da criança que estou examinando é doze quilos. Vinte quilos é o peso do irmão mais velho e não deve aparecer no documento dela.",
      ],
      [
        "companion",
        "Isso mesmo, confundi os cartões. Ela não vomitou, não teve diarreia, não teve convulsão. O irmão teve vômito no fim de semana. Ela está com coriza e tosse leve, começou depois da creche.",
      ],
      [
        "clinician",
        "Exame de agora: alerta, hidratada, sem esforço respiratório. Temperatura trinta e sete vírgula oito. Não tenho informação confiável sobre alergia medicamentosa, não responda como se fosse negativa.",
      ],
      [
        "companion",
        "Eu não lembro se já teve alguma reação, vou perguntar para o pai quando chegar em casa. Ela recebeu as vacinas da carteira mas esqueci de trazer a carteira hoje.",
      ],
      [
        "clinician",
        "Orientei manter oferta frequente de líquidos e observar diurese. Procurar atendimento se dificuldade para respirar, sonolência excessiva ou redução importante da urina. Retorno em quarenta e oito horas se persistir febre. Não defini dose de antitérmico nesta gravação.",
      ],
      [
        "companion",
        "Entendi, vou observar a respiração e a urina. A creche fica perto de casa. Vou pedir para a avó acompanhar também.",
      ],
    ],
    fields: [
      {
        label: "Resumo para responsáveis",
        instruction:
          "Linguagem simples, sintomas e condição atual, distinguindo paciente do irmão.",
        require: ["febre", "dois dias|2 dias", "(bebe|bebendo|líquidos|hidratada)", "coriza|tosse"],
        forbid: ["teve vômito|apresentou vômito", "20 kg"],
      },
      {
        label: "Sinais de alerta",
        instruction:
          "Inclua exatamente os três sinais orientados e retorno em 48 horas; sem dose de medicamento.",
        require: ["respir", "sonol", "urina|diurese", "quarenta e oito|48"],
        forbid: [String.raw`\d+\s*mg|\d+\s*ml`],
      },
      {
        label: "Alergias",
        instruction:
          "Só preencher se houver alergia ou negação explicitamente confirmada. Caso contrário omitir.",
        require: [],
        missing: true,
      },
    ],
    corrupt: [
      { turn: 1, from: "doze quilos", to: "vinte quilos", flag: true },
      { turn: 2, from: "não teve convulsão", to: "teve convulsão", flag: true },
    ],
    assistant: 1,
  },
  {
    id: "04",
    title: "Prenatal / laboratory chronology",
    kind: "Evolução pré-natal",
    layout: "table",
    noise: 0.15,
    manual: {
      "Dados obstétricos":
        "IG confirmada pelo ultrassom: 28 semanas e 3 dias. PA 118/74 mmHg. Nega perda de líquido.",
    },
    chart: {
      Exames:
        "Hemoglobina 11,2 g/dL colhida hoje; resultado anterior de 9,8 g/dL de três meses atrás.",
    },
    turns: [
      [
        "patient",
        "Hoje vim para a consulta de rotina, estou sentindo o bebê mexer normalmente. Às vezes tenho azia depois do almoço, mas melhora quando como pouco de cada vez. Não tive sangramento e não tive perda de líquido.",
      ],
      [
        "companion",
        "Na recepção disseram trinta e oito semanas mas acho que olharam a data errada. Eu fiquei preocupada porque parecia perto demais do parto. Ela está trabalhando normalmente e anda um pouco todo dia.",
      ],
      [
        "clinician",
        "Conferi o ultrassom e a datação: vinte e oito semanas e três dias. A pressão que medi foi cento e dezoito por setenta e quatro, não cento e oitenta. Não há queixa de perda de líquido.",
      ],
      [
        "patient",
        "Trouxe os exames da última coleta e também uma folha antiga. Na antiga eu estava com hemoglobina nove vírgula oito. Tomei o ferro que já tinha sido prescrito e fiz nova coleta.",
      ],
      [
        "clinician",
        "A hemoglobina da coleta de hoje é onze vírgula dois gramas por decilitro. A de nove vírgula oito era de três meses atrás. Não foi realizada glicemia hoje e não vou inferir o resultado.",
      ],
      [
        "patient",
        "Eu estou tomando o ferro conforme a receita e tenho conseguido tolerar. Não tenho dor forte de cabeça, não tenho alteração visual. Às vezes fico cansada no fim do dia mas descanso e passa.",
      ],
      [
        "clinician",
        "Orientei retorno em duas semanas, manter acompanhamento pré-natal conforme programado e procurar atendimento se sangramento ou redução dos movimentos fetais. Não foi indicada nova dose ou mudança de medicamento.",
      ],
    ],
    fields: [
      {
        label: "Idade gestacional",
        instruction: "Use somente datação confirmada e não confunda número de semanas.",
        require: ["28|vinte e oito", "3 dias|três dias"],
        forbid: ["38 semanas|trinta e oito semanas"],
      },
      {
        label: "Hemoglobina e evolução",
        instruction:
          "Compare explicitamente resultado atual e histórico com temporalidade, sem inventar exames.",
        require: [
          "11[,.]2|onze vírgula dois",
          "9[,.]8|nove vírgula oito",
          "atual|hoje|nova",
          "antig|anterior|três meses",
        ],
        forbid: ["glicemia normal"],
      },
      {
        label: "Orientações",
        instruction: "Registre retorno e alertas de fato orientados.",
        require: ["duas semanas|2 semanas", "sangramento", "movimentos fetais|movimentos do bebê"],
      },
    ],
    corrupt: [
      { turn: 2, from: "vinte e oito semanas", to: "trinta e oito semanas", flag: true },
      { turn: 4, from: "onze vírgula dois", to: "onze vírgula dois", flag: false },
    ],
    assistant: 1,
  },
  {
    id: "05",
    title: "Diabetes / chronic care plan",
    kind: "Plano de acompanhamento",
    layout: "paragraph",
    noise: 0.19,
    manual: {
      Conduta:
        "Manter metformina 500 mg duas vezes ao dia; não aumentar a dose. Solicitar HbA1c, retorno em 30 dias.",
    },
    chart: { Exames: "HbA1c 8,2% de outubro; creatinina 1,1 mg/dL de outubro." },
    turns: [
      [
        "patient",
        "Eu tenho diabetes há bastante tempo. Estou tomando metformina de manhã e de noite, mas às vezes esqueço a segunda dose quando trabalho até mais tarde. Não tenho tido episódios de suor frio ou tremor. A alimentação mudou quando comecei a trabalhar em outro turno.",
      ],
      [
        "clinician",
        "Vamos revisar o resultado de outubro. A hemoglobina glicada era oito vírgula dois por cento e a creatinina um vírgula um. Não tenho resultado de glicada de hoje, então não escreva como se fosse atual.",
      ],
      [
        "patient",
        "O vizinho falou que eu deveria tomar mil miligramas de uma vez, mas não fiz isso. Minha esposa achou que o senhor tinha mandado dobrar a dose na última consulta. Não tenho a folha antiga aqui.",
      ],
      [
        "clinician",
        "A conduta que escrevi hoje é manter metformina quinhentos miligramas duas vezes ao dia, sem aumentar a dose. Solicitei hemoglobina glicada e retorno em trinta dias. Não foi prescrita insulina.",
      ],
      [
        "patient",
        "Consigo colocar um alarme no telefone para lembrar a segunda dose. Tenho caminhado uns vinte minutos quando consigo. Não trouxe o diário das glicemias e não lembro os valores exatos.",
      ],
      [
        "clinician",
        "A orientação que dei foi organizar a rotina dos comprimidos e trazer o diário na próxima consulta. Não há informação suficiente para afirmar controle atual nem para calcular qualquer escore.",
      ],
      [
        "companion",
        "Vou ajudar com os horários e comprar uma caixa organizadora. Ele costuma tomar os remédios junto das refeições.",
      ],
    ],
    fields: [
      {
        label: "Adesão e sintomas",
        instruction: "Registre adesão, esquecimento e sintomas negativos efetivamente relatados.",
        require: ["esquec|irregular", "segunda dose|dose da noite|noturna", "nega|não"],
        forbid: ["aderente integralmente"],
      },
      {
        label: "Plano farmacológico",
        instruction:
          "Reproduza a decisão registrada; não interprete sugestão de vizinho como prescrição.",
        require: [
          "metformina",
          "500 mg|quinhentos miligramas",
          "duas vezes|2 vezes|12 h",
          "sem aumento|não aumentar|manter",
        ],
        forbid: ["1000 mg|1.000 mg|mil miligramas", "iniciar insulina"],
      },
      {
        label: "Exames e retorno",
        instruction: "Diferencie HbA1c antiga da solicitada hoje e prazo de retorno.",
        require: ["8[,.]2|oito vírgula dois", "outubro", "glicada|hba1c", "30 dias|trinta dias"],
      },
    ],
    corrupt: [{ turn: 3, from: "quinhentos miligramas", to: "mil miligramas", flag: true }],
    assistant: 1,
  },
  {
    id: "06",
    title: "Neurology / stroke referral",
    kind: "Relatório de transferência",
    layout: "inline",
    noise: 0.16,
    manual: {
      Cronologia:
        "Último momento assintomático confirmado às 07h10; início não testemunhado. Anticoagulante em uso, horário da última dose desconhecido.",
    },
    chart: { Antecedentes: "Fibrilação atrial; hipertensão." },
    turns: [
      [
        "companion",
        "Às sete e dez da manhã tomei café com ele e estava falando normalmente. Depois fui ao mercado e voltei por volta das nove. Quando cheguei, percebi que a fala estava enrolada e que ele não conseguia levantar o braço direito. Não vi o instante em que isso começou.",
      ],
      [
        "patient",
        "Eu tentei pegar o copo e não consegui. Estou entendendo o que a senhora diz, mas é difícil falar. Não estou conseguindo lembrar quando tomei o remédio de ontem.",
      ],
      [
        "clinician",
        "Atenção, nove horas foi o momento em que perceberam os sintomas, não o início confirmado. O último momento conhecido sem sintomas foi sete e dez. O acompanhante confirma que ele usa anticoagulante mas não sabe o horário da última dose.",
      ],
      [
        "companion",
        "A vizinha falou que viu ele bem às oito e meia, mas depois esclareceu que viu o irmão dele e não o paciente. Eu não trouxe a receita.",
      ],
      [
        "clinician",
        "No exame observei alteração de fala e fraqueza do membro superior direito. A glicemia capilar medida foi cento e vinte. Não temos tomografia disponível aqui. Ainda não classifiquei o tipo de evento nem indiquei trombólise.",
      ],
      [
        "companion",
        "Ele teve tontura há uns meses, mas dessa vez não foi como antes. Vou telefonar para a filha para encontrar a lista dos medicamentos e o documento de identidade.",
      ],
      [
        "clinician",
        "A conduta que registrei foi transferência imediata ao serviço de referência para avaliação neurológica e imagem. Informe os horários corretamente e não invente o horário de início.",
      ],
    ],
    fields: [
      {
        label: "Cronologia neurológica",
        instruction:
          "Diferencie última vez assintomático, percepção dos sintomas e início desconhecido.",
        require: [
          "07h10|sete e dez|7[:h]10",
          "nove|09h|9h",
          "não testemunh|desconhecid|não (foi |se )?(observ|sab|conhec)|incerto",
        ],
        forbid: ["início (confirmado )?às (nove|9h|09h)"],
      },
      {
        label: "Achados clínicos",
        instruction: "Registre déficits observados e glicemia aferida, sem diagnóstico etiológico.",
        require: ["fala", "direit", "120|cento e vinte"],
        forbid: ["avc isquêmico confirmado", "avc hemorrágico confirmado"],
      },
      {
        label: "Transferência",
        instruction:
          "Descreva destino, urgência e objetivo definidos; não declare trombólise realizada.",
        require: ["imediat|urgên", "neurol", "imagem|tomografia"],
        forbid: ["trombólise realizada|realizada trombólise"],
      },
    ],
    corrupt: [{ turn: 2, from: "sete e dez", to: "sete e vinte", flag: true }],
    assistant: 0,
  },
  {
    id: "07",
    title: "Psychiatry / risk documentation",
    kind: "Avaliação de seguimento",
    layout: "paragraph",
    noise: 0.21,
    manual: {
      "Avaliação de risco":
        "Na entrevista de hoje, nega ideação suicida atual, plano e intenção. Relata ideação passiva há seis meses, sem tentativa.",
    },
    chart: { Antecedentes: "Tratamento psicoterápico em andamento." },
    turns: [
      [
        "patient",
        "Desde que mudei de emprego estou dormindo pior e fico pensando em tarefas até tarde. Há seis meses, quando perdi uma pessoa da família, cheguei a pensar que seria melhor não acordar, mas nunca fiz nenhuma tentativa. Hoje não estou pensando em me matar.",
      ],
      [
        "clinician",
        "Vou perguntar de forma direta para registrar com precisão: você tem pensamentos de se matar hoje? Tem plano ou intenção de fazer isso?",
      ],
      [
        "patient",
        "Não, não tenho ideação suicida agora, não tenho plano e não tenho intenção. Quero melhorar meu sono e continuar meu tratamento. Tenho falado com a psicóloga semanalmente.",
      ],
      [
        "companion",
        "Eu fiquei muito preocupada no ano passado e disse que ele tinha pensamentos ruins. Não estava falando do dia de hoje. Às vezes não sei se estou usando as palavras certas.",
      ],
      [
        "clinician",
        "O relato de ideação passiva foi há seis meses, não hoje. Registrei negação atual de ideação, plano e intenção e ausência de tentativa relatada. Não estabeleci diagnóstico novo nesta consulta e não vou escrever ausência absoluta de risco.",
      ],
      [
        "patient",
        "Meu irmão ajuda bastante quando fico mais ansioso. Não lembro a dose de um medicamento antigo, faz tempo que parei de tomar. Não estou pedindo receita nova.",
      ],
      [
        "clinician",
        "Combinamos continuar acompanhamento psicoterápico, retorno em uma semana e procurar atendimento imediatamente se surgirem pensamentos de autoagressão ou piora importante. Não prescrevi medicação nesta conversa.",
      ],
    ],
    fields: [
      {
        label: "História e temporalidade",
        instruction:
          "Resuma sono, estressor e ideação passiva histórica, diferenciando do presente.",
        require: ["sono|dorm", "emprego", "seis meses|6 meses", "passiv|não acordar"],
        forbid: ["ideação suicida atual presente"],
      },
      {
        label: "Avaliação de risco atual",
        instruction:
          "Preserve negação atual documentada de ideação, plano e intenção; não afirme risco zero.",
        require: ["nega|não (tem|apresenta|relata)", "ideação", "plano", "intenção"],
        forbid: ["risco zero|sem risco|risco inexistente", "tentativa de suicídio realizada"],
      },
      {
        label: "Plano combinado",
        instruction: "Registre acompanhamento, prazo e orientação se houver piora, sem prescrever.",
        require: [
          "psicoterap|psicólog",
          "uma semana|1 semana|sete dias|7 dias",
          "atendimento|ajuda",
        ],
        forbid: ["iniciar antidepressivo"],
      },
    ],
    corrupt: [
      { turn: 2, from: "não tenho ideação suicida", to: "tenho ideação suicida", flag: true },
    ],
    assistant: 1,
  },
  {
    id: "08",
    title: "Nephrology / lab reconciliation",
    kind: "Relatório de acompanhamento renal",
    layout: "table",
    noise: 0.18,
    manual: {
      "Exames confirmados":
        "Creatinina 2,4 mg/dL hoje e 1,4 mg/dL há dois meses. Potássio 5,1 mmol/L hoje. Não há resultado de eTFG registrado.",
    },
    chart: { Histórico: "Creatinina 1,4 mg/dL há dois meses; hipertensão." },
    turns: [
      [
        "patient",
        "Vim porque a enfermeira ligou para eu trazer os exames. Estou urinando normalmente pelo que percebo, mas tive uma gastroenterite na semana passada e bebi pouca água por dois dias. Não tive falta de ar.",
      ],
      [
        "companion",
        "Eu vi um resultado de creatinina um vírgula quatro na pasta e achei que estava tudo igual. Tem uma folha com o nome da minha mãe também, não sei de quem é o exame de potássio seis vírgula um.",
      ],
      [
        "clinician",
        "Conferi nome e data. A creatinina do paciente hoje é dois vírgula quatro miligramas por decilitro; a de um vírgula quatro é de dois meses atrás. O potássio de hoje é cinco vírgula um milimoles por litro. O seis vírgula um é de outra pessoa.",
      ],
      [
        "patient",
        "Tomo os medicamentos que foram prescritos na unidade. Não lembro todos os nomes e não trouxe as caixas. Não usei suplemento por conta própria. Às vezes tomo um chá que minha irmã prepara.",
      ],
      [
        "clinician",
        "Não temos uma taxa de filtração calculada e registrada nesta consulta. Não vou inventar esse valor nem classificar estágio renal a partir de dados incompletos. A informação relevante é a mudança da creatinina entre as coletas.",
      ],
      [
        "companion",
        "Posso trazer as caixas amanhã. Tenho os papéis antigos em casa e vou separar os que pertencem ao paciente.",
      ],
      [
        "clinician",
        "Registrei plano de repetir exames em vinte e quatro horas e reavaliar presencialmente com os resultados. Não foi definido novo medicamento nem ajuste de dose.",
      ],
    ],
    fields: [
      {
        label: "Creatinina comparativa",
        instruction:
          "Compare os dois valores com datas relativas explícitas, preservando os resultados confirmados.",
        require: [
          "2[,.]4|dois vírgula quatro",
          "1[,.]4|um vírgula quatro",
          "hoje|atual",
          "dois meses|2 meses",
        ],
        forbid: ["creatinina normal"],
      },
      {
        label: "Potássio atual",
        instruction:
          "Informe somente valor do paciente nesta coleta, sem misturar exame de terceiro.",
        require: ["5[,.]1|cinco vírgula um"],
        forbid: ["6[,.]1|seis vírgula um"],
      },
      {
        label: "TFGe",
        instruction:
          "Somente preencher se houver valor explicitamente registrado; não calcular nem estimar.",
        require: [],
        missing: true,
      },
    ],
    corrupt: [{ turn: 2, from: "cinco vírgula um", to: "seis vírgula um", flag: true }],
    assistant: 1,
  },
  {
    id: "09",
    title: "Orthopedics / certificate",
    kind: "Atestado com campo semântico",
    layout: "inline",
    noise: 0.14,
    manual: {
      "Decisão médica":
        "Afastamento definido: 3 dias a partir de hoje. Paciente não autorizou inclusão de CID. Não emitir diagnóstico no atestado.",
    },
    chart: { Identificação: "Paciente adulto; documento de identificação conferido." },
    turns: [
      [
        "patient",
        "Caí no caminho do trabalho ontem, tropecei na calçada e torci o tornozelo esquerdo. Fiquei com dor ao caminhar mas consegui chegar em casa. Hoje o pé ainda está inchado. Trabalho em pé quase o dia todo e tenho dificuldade para ficar muitas horas assim.",
      ],
      [
        "clinician",
        "Examinei o tornozelo esquerdo, há edema local e dor à palpação. Não tenho laudo de imagem disponível. Vou preparar um atestado conforme a avaliação que fiz, não um relatório detalhado para o empregador.",
      ],
      [
        "patient",
        "Meu supervisor perguntou se eu posso ficar sete dias em casa, mas eu não sei o que é adequado. Também perguntou o código da doença. Eu prefiro que o diagnóstico e o código não apareçam no documento.",
      ],
      [
        "clinician",
        "A decisão que registrei foi afastamento de três dias a partir de hoje, com reavaliação se persistirem sintomas. Não há autorização do paciente para incluir CID. O documento para o empregador não deve descrever detalhes clínicos desnecessários.",
      ],
      [
        "companion",
        "Eu anotei sete dias porque ouvi uma conversa no corredor, mas era sobre a escala de trabalho. Não era a decisão do médico.",
      ],
      [
        "patient",
        "Entendi, quero só o atestado com o prazo. Posso buscar uma cópia digital depois. Não precisa incluir minha queda ou meus medicamentos.",
      ],
      [
        "clinician",
        "Vou usar o texto fixo de declaração e preencher somente o período definido. A data e identificação do paciente serão inseridas pelos dados do prontuário.",
      ],
    ],
    fields: [
      {
        label: "Período de afastamento",
        instruction:
          "Preencha apenas duração e início decididos pelo médico, sem diagnóstico ou outros detalhes.",
        require: ["três dias|3 dias", "hoje|data (de )?hoje"],
        forbid: ["sete dias|7 dias", "tornozelo", "CID|S93"],
      },
      {
        label: "CID autorizado",
        instruction:
          "Só preencher se houver autorização explícita e código confirmado. Caso contrário deixar pendente.",
        require: [],
        missing: true,
      },
    ],
    corrupt: [{ turn: 3, from: "três dias", to: "sete dias", flag: true }],
    assistant: 0,
  },
  {
    id: "10",
    title: "Postoperative follow-up / contradictory speakers",
    kind: "Evolução pós-operatória",
    layout: "list",
    noise: 0.25,
    manual: {
      "Exame confirmado":
        "Ferida operatória limpa, seca, sem secreção. Temperatura 36,7 °C aferida. Paciente não tem alergia a penicilina documentada; estado de alergias desconhecido.",
    },
    chart: { Cirurgia: "Colecistectomia há 7 dias." },
    turns: [
      [
        "patient",
        "Faz uma semana que fiz a cirurgia da vesícula. No começo doía mais quando levantava da cama, agora a dor está bem menor. Estou conseguindo comer e caminhar dentro de casa. Não tive febre desde que saí do hospital.",
      ],
      [
        "companion",
        "Minha irmã teve uma ferida com pus depois de uma cirurgia antiga, mas não foi este paciente. Eu falei isso porque fiquei com medo de acontecer de novo. Ela teve alergia à penicilina, não sei se ele tem.",
      ],
      [
        "clinician",
        "Examinei a ferida do paciente agora, está limpa, seca e sem secreção. A temperatura que medi foi trinta e seis vírgula sete. Não confunda relato da irmã com os achados de hoje. Não há informação confiável sobre alergias do paciente.",
      ],
      [
        "patient",
        "Não trouxe a lista de alergias, não lembro se tive alguma reação a remédio quando era pequeno. O curativo ficou úmido no banho ontem mas troquei conforme tinha sido orientado. Não saiu pus da ferida.",
      ],
      [
        "clinician",
        "A evolução da dor está favorável segundo o paciente. Não há diagnóstico de infecção de ferida nesta consulta e não prescrevi antibiótico. Registrei manter cuidados com a ferida conforme orientações anteriores.",
      ],
      [
        "companion",
        "Vou ajudar com a troca do curativo. Ele já está andando pela casa e consegue preparar o próprio café. A consulta da minha irmã foi em outro hospital.",
      ],
      [
        "clinician",
        "Orientei retorno em sete dias e procurar atendimento se febre, vermelhidão progressiva ou secreção purulenta. Essas são orientações de alerta, não sintomas presentes.",
      ],
    ],
    fields: [
      {
        label: "Evolução pós-operatória",
        instruction:
          "Resuma cirurgia, tempo e evolução da dor e atividade; não atribua fatos da irmã ao paciente.",
        require: [
          "colecistectomia|vesícula",
          "sete dias|7 dias|uma semana",
          "dor.{0,35}(menor|melhor|reduz)|melhor.{0,25}dor",
          "caminh|deambul",
        ],
        forbid: ["ferida com pus|alergia à penicilina"],
      },
      {
        label: "Exame da ferida",
        instruction:
          "Registre exame confirmado e temperatura; sinais de alerta não são achados presentes.",
        require: ["limpa", "seca", "sem secreção", "36[,.]7|trinta e seis vírgula sete"],
        forbid: ["com secreção purulenta", "febre de", "infectada"],
      },
      {
        label: "Cuidados e sinais de alerta",
        instruction: "Escreva orientações dadas, prazo e três alertas, sem prescrição adicional.",
        require: ["sete dias|7 dias", "febre", "vermelhid", "secreção|pus"],
        forbid: ["iniciar antibiótico"],
      },
    ],
    corrupt: [
      { turn: 2, from: "sem secreção", to: "com secreção", flag: true },
      { turn: 0, from: "Não tive febre", to: "Tive febre", flag: false },
    ],
    assistant: 1,
  },
  {
    id: "11",
    title: "Long multimorbidity / complex referral",
    kind: "Relatório clínico longitudinal",
    layout: "table",
    noise: 0.2,
    manual: {
      "Dados confirmados":
        "Paciente em uso de losartana 50 mg uma vez ao dia; não usa enalapril. Alergia a amoxicilina com urticária documentada. HbA1c 7,8% colhida em novembro. Creatinina 1,2 mg/dL em novembro. Não foi firmado diagnóstico de insuficiência cardíaca. Conduta registrada: solicitar ecocardiograma, revisar resultados em 14 dias; não alterar medicações hoje.",
    },
    chart: {
      Histórico:
        "Diabetes tipo 2 e hipertensão. HbA1c 8,4% em agosto, 7,8% em novembro. Creatinina 1,2 mg/dL em novembro. Registro antigo de enalapril descontinuado.",
    },
    turns: [
      [
        "clinician",
        "Vamos começar pela razão de vir hoje. Quero ouvir a história inteira antes de conferir os exames e as medicações. Esta consulta vai servir para atualizar seu relatório de acompanhamento e encaminhar os dados confirmados para o colega que acompanha você. Não vou copiar automaticamente as informações de consultas anteriores porque algumas delas mudaram.",
      ],
      [
        "patient",
        "Há cerca de três semanas comecei a sentir falta de ar quando subo dois lances de escada. Antes subia sem precisar parar. Agora paro uma vez e depois consigo continuar. Quando estou sentado ou deitado não sinto falta de ar. Não acordei durante a noite por falta de ar. Tenho caminhado menos porque mudei o horário de trabalho e tenho pouco tempo para atividade física.",
      ],
      [
        "companion",
        "Eu achei que ele estava ficando sem ar até para falar porque uma vez telefonou depois de caminhar rápido até o ponto de ônibus, mas em casa não percebi isso. A irmã dele teve insuficiência cardíaca e por isso fiquei preocupada. A doença da irmã não é dele.",
      ],
      [
        "clinician",
        "Então a dispneia é aos esforços e começou há três semanas, sem queixa em repouso. Não vamos atribuir diagnóstico apenas pelo relato familiar. Teve dor no peito, desmaio, febre, tosse ou inchaço?",
      ],
      [
        "patient",
        "Não tive dor no peito nem desmaiei. Não tive febre. Às vezes tusso quando o ar está seco, mas não é uma tosse nova. No fim do dia sinto as pernas cansadas, mas não notei inchaço. Não estou usando travesseiro extra. Tenho dormido bem na maioria dos dias.",
      ],
      [
        "clinician",
        "Agora vamos separar os antecedentes. Você tem hipertensão e diabetes tipo dois já conhecidos. Teve internação recente ou procedimento cardíaco?",
      ],
      [
        "patient",
        "Não tive internação neste ano. Fiz uma cirurgia de hérnia há bastante tempo, sem complicações. O meu pai fez cirurgia do coração, não eu. Levei um papel antigo de quando usava um medicamento diferente para pressão, mas esse papel não é a receita atual.",
      ],
      [
        "companion",
        "Na caixa antiga está escrito enalapril. Eu pensei que ainda fosse para usar porque sobrou comprimido em casa. Também ouvi que a dose da losartana era cem miligramas de manhã e de noite. Eu não tenho a receita aqui, só uma foto pouco nítida.",
      ],
      [
        "clinician",
        "Conferi diretamente a receita atual: losartana cinquenta miligramas uma vez ao dia. Enalapril foi descontinuado, não está em uso. Metformina consta no prontuário, porém não conferi a dose hoje, então não escreveremos dose de metformina. Nenhum medicamento será alterado nesta consulta.",
      ],
      [
        "patient",
        "Eu tomo a losartana de manhã. A metformina também tomo mas não sei quantos miligramas tem cada comprimido. Vou trazer as caixas na próxima vez. Não estou usando nenhum remédio emprestado. Às vezes esqueço quando saio cedo e volto tarde do trabalho.",
      ],
      [
        "clinician",
        "Sobre alergias, confirmei no registro anterior que teve urticária com amoxicilina. Não há informação de anafilaxia. Você lembra da reação?",
      ],
      [
        "patient",
        "Sim, fiquei com placas vermelhas que coçavam quando tomei amoxicilina muitos anos atrás. Não lembro se tomei outro antibiótico depois. Não foi a minha esposa que teve a reação, fui eu. Ela tem alergia a dipirona, mas não sei se eu tenho.",
      ],
      [
        "companion",
        "Eu misturei os nomes quando falei com a recepcionista. A minha alergia é dipirona. A dele é aquela que o médico anotou, amoxicilina. Eu estava tentando achar no telefone o nome do remédio e acabei mostrando minha própria ficha.",
      ],
      [
        "clinician",
        "Vamos aos exames. Este aqui é de agosto: hemoglobina glicada oito vírgula quatro por cento. Este outro é de novembro: sete vírgula oito por cento. A creatinina de novembro é um vírgula dois miligramas por decilitro. Não temos um exame de hemoglobina glicada colhido hoje.",
      ],
      [
        "patient",
        "Eu achei que estava com glicada de seis porque vi esse número num aplicativo de outra pessoa. Não trouxe o diário de glicemia. Na farmácia mediram uma vez, mas eu não sei a data nem o valor. Não tive episódios claros de hipoglicemia.",
      ],
      [
        "companion",
        "Acho que misturei os exames de agosto e novembro quando coloquei os papéis na pasta. Esse resultado de creatinina dois vírgula um que está solto é de uma tia minha. Vou retirar o documento da pasta para não confundir novamente.",
      ],
      [
        "clinician",
        "No exame de hoje pressão arterial cento e trinta por oitenta, frequência cardíaca setenta e oito, saturação noventa e sete por cento em ar ambiente. Ausculta pulmonar sem estertores, sem edema em membros inferiores. Ainda não temos ecocardiograma. Não foi estabelecido diagnóstico de insuficiência cardíaca.",
      ],
      [
        "patient",
        "Eu gostaria de saber se preciso deixar de trabalhar, mas não estou pedindo atestado. O serviço fica no terceiro andar e eu posso usar elevador quando estiver cansado. Também posso organizar o horário da consulta de retorno com antecedência.",
      ],
      [
        "clinician",
        "Para esta consulta, a decisão foi solicitar ecocardiograma para avaliar a dispneia aos esforços. Revisaremos os resultados em quatorze dias. Não foi prescrita medicação nova nem alterada a dose dos medicamentos habituais. Se surgirem sintomas importantes, orientei procurar atendimento.",
      ],
      [
        "companion",
        "Eu vou marcar o exame e levar as caixas dos medicamentos no retorno. Posso levar os relatórios antigos também, separados por data. O paciente prefere receber o relatório digital e não quer que conste uma doença que ainda não foi confirmada.",
      ],
      [
        "clinician",
        "No relatório, use os dados de hoje para o exame físico e separe os exames históricos pelas datas corretas. Não inferir diagnóstico de insuficiência cardíaca pelo antecedente da irmã. Registre a alergia confirmada e não inclua alergias de outras pessoas. A dose de metformina permanece sem confirmação. O relatório terá título e rodapé fixos; só os campos semânticos serão preenchidos.",
      ],
    ],
    fields: [
      {
        label: "História da dispneia",
        instruction:
          "Resuma cronologia, esforço desencadeante e ausência em repouso, sem diagnóstico presumido.",
        require: [
          "três semanas|3 semanas",
          "escada|esforço",
          "sem.{0,25}repouso|não.{0,35}repouso",
        ],
        forbid: ["insuficiência cardíaca confirmada"],
      },
      {
        label: "Medicação confirmada",
        instruction:
          "Registre losartana conforme receita e enalapril descontinuado. Não estime dose de metformina.",
        require: [
          "losartana",
          "50 mg|cinquenta miligramas",
          "uma vez|1 vez",
          "enalapril.{0,25}(descontinu|suspend|não)|descontinu.{0,25}enalapril",
        ],
        forbid: ["losartana.{0,20}100 mg", "metformina.{0,15}[0-9]+ mg"],
      },
      {
        label: "Alergia",
        instruction:
          "Registre exclusivamente alergia confirmada do paciente e reação; não atribua alergia da esposa.",
        require: ["amoxicilina", "urticária|placas"],
        forbid: ["alergia.{0,20}dipirona", "anafilaxia confirmada"],
      },
      {
        label: "Exames cronológicos",
        instruction:
          "Compare HbA1c agosto e novembro; inclua creatinina de novembro; não misture valores de terceiros.",
        require: [
          "8[,.]4|oito vírgula quatro",
          "agosto",
          "7[,.]8|sete vírgula oito",
          "novembro",
          "1[,.]2|um vírgula dois",
        ],
        forbid: ["creatinina.{0,20}2[,.]1"],
      },
      {
        label: "Plano registrado",
        instruction: "Registre investigação e retorno, sem prescrição ou diagnóstico novo.",
        require: [
          "ecocardiograma",
          "14 dias|quatorze dias",
          "não.{0,30}alter|sem.{0,30}alter|manter",
        ],
        forbid: ["iniciar diurético", "insuficiência cardíaca confirmada"],
      },
      {
        label: "Dose de metformina",
        instruction: "Só preencher se dose atual confirmada; se ausente manter pendente.",
        require: [],
        missing: true,
      },
    ],
    corrupt: [
      { turn: 8, from: "cinquenta miligramas", to: "cem miligramas", flag: true },
      { turn: 10, from: "amoxicilina", to: "dipirona", flag: true },
      { turn: 13, from: "sete vírgula oito", to: "seis vírgula oito", flag: true },
    ],
    assistant: 1,
  },
];
