const title = 'Los dominios de IANA';
const passage =
  'IANA reserva algunos dominios para usos concretos. Los dominios example.com y example.org sirven para documentación. Cualquier persona puede usarlos en un ejemplo. No se pueden registrar ni transferir esos dominios. Algunos otros dominios se reservan por razones técnicas.';
const examples = [
  {
    prompt: 'Explica el uso de los dominios de ejemplo.',
    answer: 'Los dominios de ejemplo sirven para documentación.',
    explanation: 'Sirven concuerda con dominios.',
  },
  {
    prompt: 'Explica una regla de IANA.',
    answer: 'No se pueden transferir los dominios de ejemplo.',
    explanation: 'No se pueden indica una prohibición.',
  },
];
const reading = [
  ['¿Quién reserva algunos dominios?', 'IANA', 'Un lector', 'Un comprador', 'Un usuario'],
  [
    '¿Qué dominio sirve para documentación?',
    'example.org',
    'iana.org',
    'Un dominio privado',
    'Un dominio personal',
  ],
  [
    '¿Quién puede usar un dominio de ejemplo?',
    'Cualquier persona',
    'Solo IANA',
    'Solo un comprador',
    'Nadie',
  ],
  [
    '¿Qué no se puede hacer con esos dominios?',
    'Transferirlos',
    'Citarlos',
    'Escribirlos',
    'Mencionarlos',
  ],
  [
    '¿Por qué se reservan algunos otros dominios?',
    'Por razones técnicas',
    'Para venderlos',
    'Para cambiar de idioma',
    'Para enseñar mapas',
  ],
];
const grammar = [
  ['IANA _____ algunos dominios.', 'reserva', 'reservo', 'reservas', 'reservamos'],
  ['Los dominios de ejemplo _____ para documentación.', 'sirven', 'sirvo', 'sirve', 'sirves'],
  ['Una persona _____ usar esos dominios.', 'puede', 'puedo', 'puedes', 'podemos'],
  ['No se _____ registrar esos dominios.', 'pueden', 'puedo', 'puedes', 'podemos'],
  [
    'Algunos dominios se _____ por razones técnicas.',
    'reservan',
    'reservo',
    'reservas',
    'reservamos',
  ],
];

function readingSupport(item) {
  const address = (field) =>
    item.sourceParts.find((part) => part.fieldPath.join('.') === field).index;
  const passageIndex = address('passageText');
  const reason = 'El texto de IANA apoya la respuesta.';
  return {
    options: item.content.options.map((_, optionIndex) => ({
      optionIndex,
      status: optionIndex === item.content.correctIndex ? 'supported' : 'unstated',
      passagePartIndices: optionIndex === item.content.correctIndex ? [passageIndex] : [],
    })),
    constraints: ['actor', 'action', 'time_order', 'negation', 'quantity', 'scope'].map((kind) => ({
      kind,
      status: 'satisfied',
      questionPartIndex: address('question'),
      passagePartIndices: [passageIndex],
      reason,
    })),
    explanation: {
      status: 'supported',
      explanationPartIndex: address('explanation'),
      passagePartIndices: [passageIndex],
      reason,
    },
  };
}

export function sourceClassProviderFixture(system, user) {
  if (!system.includes('IANA') && !/IANA|example\.org|dominios de ejemplo/.test(user ?? '')) return;
  if (system.startsWith('You are a language-learning content editor.')) {
    if (
      !system.includes('Source title: IANA-managed Reserved Domains') ||
      !system.includes('RFC 2606 and RFC 6761')
    )
      throw new Error('Expected the extracted IANA reserved domains article');
    return passage;
  }
  if (system.startsWith('You are a language teacher writing the opening teaching brief'))
    return {
      purpose: 'Explica las reglas de IANA sobre los dominios de ejemplo.',
      about: { exampleIndex: 0 },
      focus: [{ text: 'El verbo sirven va en plural.', exampleIndex: 0 }],
      tips: [{ text: 'Sirven para introduce un uso.', exampleIndex: 0 }],
      examples: [
        {
          target: examples[0].answer,
          note: examples[0].explanation,
        },
      ],
      visuals: null,
    };
  if (
    system.startsWith('You are teaching a ') &&
    system.includes('before any assessment questions')
  )
    return {
      version: 1,
      title,
      workedExamples: examples,
      explanation:
        'Usa el presente para explicar las reglas de IANA. El verbo concuerda con el sujeto. Sirven para indica un uso y no se pueden indica una prohibición.',
      commonMistake: {
        incorrect: 'Los dominios sirve para documentación.',
        correction: examples[0].answer,
        explanation: 'El sujeto dominios es plural.',
      },
      guidedPractice: {
        prompt: 'Describe qué hace IANA con algunos dominios.',
        hint: 'IANA es un sujeto singular.',
        answer: 'IANA reserva algunos dominios.',
        explanation: 'Reserva es la forma singular del presente.',
      },
    };
  if (system.startsWith('You are a language-lesson quiz author. Generate ')) {
    const count = Number(
      /^You are a language-lesson quiz author\. Generate (\d+)/.exec(system)?.[1]
    );
    const isReading = system.includes('for the reading section');
    return {
      passage: isReading ? passage : '',
      questions: (isReading ? reading : grammar)
        .slice(0, count)
        .map(([question, ...options], index) => ({
          ...(!isReading ? { taskContext: 'Elige la forma correcta en el contexto de IANA.' } : {}),
          question,
          options,
          correctIndex: 0,
          passageRef: '',
          explanation: isReading
            ? passage.split('. ')[index]
            : 'El verbo concuerda con su sujeto en el contexto de IANA.',
        })),
    };
  }
  if (system.startsWith('You independently evaluate ')) {
    const { questions } = JSON.parse(user);
    return {
      passageFindings: [],
      issues: [],
      questions: questions.map(({ index, question, options }) => {
        const authored = [...reading, ...grammar].find((row) => question.endsWith(row[0]));
        if (!authored) throw new Error('Expected a fixture IANA question');
        return { index, acceptableOptionIndices: [options.indexOf(authored[1])], issues: [] };
      }),
    };
  }
  const role = /(?:Teaching review role:|Review role:) (critic|adjudicator)/i.exec(system)?.[1];
  if (role && system.includes('review') && user?.startsWith('{')) {
    const { items } = JSON.parse(user);
    if (!Array.isArray(items)) return;
    return {
      items: items.map((item) => ({
        index: item.index,
        ...(role === 'critic' ? { findings: [] } : { criticDecisions: [], newFindings: [] }),
        ...(system.startsWith('Independently review reading ') && item.content?.options
          ? { answerSupport: readingSupport(item) }
          : {}),
      })),
    };
  }
  if (
    system.startsWith('Extract useful ') &&
    system.includes('from the supplied reading passage')
  ) {
    const { passageWords } = JSON.parse(user);
    const word = passageWords.find(({ surface }) => surface === 'dominios');
    if (!word) throw new Error('Expected a vocabulary span in the IANA passage');
    return {
      words: [
        {
          lemma: 'dominio',
          gloss: 'domain',
          pos: 'noun',
          sourceSpan: { startWordIndex: word.index, endWordIndex: word.index },
          questionIndices: [],
        },
      ],
    };
  }
  if (system.startsWith('Independently review reading vocabulary')) {
    const { items } = JSON.parse(user);
    return {
      items: items.map(({ index }) => ({
        index,
        metadata: { acceptable: true, issues: [], feedback: [] },
        associations: [],
      })),
    };
  }
  if (system.startsWith('You author guided translation exercises'))
    return {
      prompts: [
        ['IANA reserves some domains.', 'IANA reserva algunos dominios.'],
        ['Example domains are used for documentation.', examples[0].answer],
        ['Example domains cannot be transferred.', examples[1].answer],
      ].map(([sourceText, modelAnswer]) => ({
        task: 'Traduce al español.',
        modelAnswer,
        sourceText,
        taskType: 'translation',
        starterText: null,
        guidance: null,
        correctionReason: null,
        ideas: null,
      })),
    };
}
