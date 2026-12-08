const objective = 'Navigate the Berlin station';
const passage =
  'Am Berliner Bahnhof trifft Mara ihren Freund Emil. Sie fahren um zehn Uhr nach Potsdam. Mara kauft zwei Fahrkarten, und Emil holt Wasser. Der Zug fährt von Gleis drei.';
const reading = [
  ['Where do Mara and Emil meet?', ['At the station', 'At the market', 'At home', 'At school']],
  ['Where are they going?', ['Potsdam', 'Hamburg', 'Leipzig', 'Bonn']],
  ['What time are they leaving?', ['Ten o’clock', 'Nine o’clock', 'At noon', 'At midnight']],
  ['Who buys the tickets?', ['Mara', 'Emil', 'Both of them', 'A friend in Potsdam']],
  ['What does Emil get?', ['Water', 'Coffee', 'Milk', 'Tea']],
];
const listening = [
  ['How many train tickets does Mara ask for?', ['Two', 'Three', 'One', 'Four']],
  ['Which platform does the train leave from?', ['Three', 'One', 'Two', 'Four']],
  ['What drink does Mara want?', ['Water', 'Tea', 'Coffee', 'Milk']],
  ['What does Mara say when she leaves?', ['Danke', 'Guten Morgen', 'Hallo', 'Bitte sehr']],
];
const turns = [
  { speaker: 'HOST', text: 'Guten Morgen. Ich brauche zwei Fahrkarten nach Potsdam.' },
  { speaker: 'EXPERT', text: 'Bitte schön. Der Zug fährt von Gleis drei.' },
  { speaker: 'HOST', text: 'Ich möchte auch Wasser. Wo ist der Laden?' },
  { speaker: 'EXPERT', text: 'Gleich links neben der Tür.' },
  { speaker: 'HOST', text: 'Danke. Jetzt gehe ich zum Zug.' },
];
const listeningAccounts = new Map([
  ['Guten Morgen.', 'Good morning.'],
  ['Ich brauche zwei Fahrkarten nach Potsdam.', 'I need two tickets to Potsdam.'],
  ['Bitte schön.', 'Here you are.'],
  ['Der Zug fährt von Gleis drei.', 'The train leaves from platform three.'],
  ['Ich möchte auch Wasser.', 'I would also like water.'],
  ['Wo ist der Laden?', 'Where is the shop?'],
  ['Gleich links neben der Tür.', 'Just to the left next to the door.'],
  ['Danke.', 'Thank you.'],
  ['Jetzt gehe ich zum Zug.', 'Now I am going to the train.'],
]);
const speaking = [
  ['Guten Morgen, wo ist der Bahnhof?', 'Good morning, where is the station?'],
  ['Ich brauche zwei Fahrkarten.', 'I need two tickets.'],
  ['Wann fährt der Zug?', 'When does the train leave?'],
  ['Vielen Dank für Ihre Hilfe.', 'Thank you very much for your help.'],
];
const writing = [
  [
    'Change the sentence to use wir instead of ich.',
    'Ich brauche eine Fahrkarte.',
    'Wir brauchen eine Fahrkarte.',
  ],
  [
    'Change the plural tickets to one ticket.',
    'Mara kauft zwei Fahrkarten.',
    'Mara kauft eine Fahrkarte.',
  ],
  [
    'Change the questions to use Sie instead of du.',
    'Kaufst du eine Fahrkarte?',
    'Kaufen Sie eine Fahrkarte?',
  ],
];

function questions(items, evidence) {
  return items.map(([question, options], index) => ({
    question,
    options,
    correctIndex: 0,
    explanation: evidence[index],
  }));
}

function readingSupport(item) {
  const part = (field) => item.sourceParts.find(({ fieldPath }) => fieldPath[0] === field).index;
  const passagePartIndices = [part('passageText')];
  return {
    options: item.content.options.map((_, optionIndex) => ({
      optionIndex,
      status: optionIndex === item.content.correctIndex ? 'supported' : 'unstated',
      passagePartIndices: optionIndex === item.content.correctIndex ? passagePartIndices : [],
    })),
    constraints: ['actor', 'action', 'time_order', 'negation', 'quantity', 'scope'].map((kind) => ({
      kind,
      status: kind === 'action' ? 'satisfied' : 'not_applicable',
      questionPartIndex: kind === 'action' ? part('question') : null,
      passagePartIndices: kind === 'action' ? passagePartIndices : [],
      reason: kind === 'action' ? item.content.explanation : 'No separate constraint applies.',
    })),
    explanation: {
      status: 'supported',
      explanationPartIndex: part('explanation'),
      passagePartIndices,
      reason: item.content.explanation,
    },
  };
}

function listeningWitness(input, critic) {
  const unitAccounts = Object.fromEntries(
    input.listeningUnits.units.map(({ unitIndex, text }) => {
      const account = listeningAccounts.get(text.trim());
      if (!account) throw new Error(`Unexpected mock exam listening source sentence: ${text}`);
      return [String(unitIndex), account];
    })
  );
  return {
    passageWitness: critic
      ? { unitAccounts, pairs: [] }
      : { pairDecisions: [], additionalPairs: [] },
    narrativeWitness: {
      turns: Object.fromEntries(
        input.listeningTurns.map(({ turnIndex }) => [
          String(turnIndex),
          critic
            ? { links: [] }
            : {
                reason: 'This turn develops the station visit without retelling an earlier event.',
                linkDecisions: {},
                additionalLinks: [],
              },
        ])
      ),
    },
  };
}

export function mockExamProviderFixture(system, user) {
  if (system.startsWith('Write a 2-speaker language lesson') && user?.includes(objective))
    return { turns, soundCues: [], references: [], vocabulary: [], places: [] };

  if (
    system.startsWith('You are a language-lesson quiz author. Generate 5') &&
    system.includes(objective) &&
    system.includes('for the reading section')
  )
    return {
      passage,
      questions: questions(reading, [
        'Mara meets Emil at the Berlin train station.',
        'They are taking the train to Potsdam.',
        'The departure is at ten o’clock.',
        'The passage says Mara buys the tickets.',
        'Emil gets water.',
      ]).map((question) => ({ ...question, passageRef: 'At the station' })),
    };

  if (
    system.startsWith('You are a language-lesson listening-comprehension quiz author.') &&
    system.includes(objective) &&
    system.includes(turns[0].text)
  )
    return {
      questions: questions(listening, [
        'Mara says she needs two tickets.',
        'The train departs from platform three.',
        'Mara says she wants water.',
        'Mara thanks the other speaker before leaving.',
      ]),
    };

  if (system.startsWith('You are a speaking-practice prompt author') && system.includes(objective))
    return {
      prompts: speaking.map(([targetPhrase, translation]) => ({
        targetPhrase,
        translation,
        ipa: null,
      })),
    };

  if (system.startsWith('You are a writing-practice task author') && system.includes(objective))
    return {
      prompts: writing.map(([task, sourceText, modelAnswer]) => ({
        task,
        sourceText,
        modelAnswer,
        taskType: 'transformation',
        starterText: null,
        guidance: null,
        correctionReason: null,
        ideas: null,
      })),
    };

  if (system.startsWith('You independently evaluate ')) {
    const input = JSON.parse(user);
    const expected = input.passage?.includes(passage)
      ? reading
      : input.passage?.includes(turns[0].text)
        ? listening
        : null;
    if (!expected) return;
    return {
      passageFindings: [],
      issues: [],
      questions: input.questions.map(({ index, question, options }) => {
        const answer = expected.find(([stem]) => stem === question)?.[1][0];
        const correctIndex = options.indexOf(answer);
        if (correctIndex < 0) throw new Error('Unexpected mock exam blind review question');
        return { index, acceptableOptionIndices: [correctIndex], issues: [] };
      }),
    };
  }

  const listeningCritic = system.startsWith('Independently extract the literal meaning');
  if (
    listeningCritic ||
    /^Independently review (reading|listening|speaking|writing) teaching content/.test(system)
  ) {
    const input = JSON.parse(user);
    if (!input.lessonContext?.objective?.includes(objective)) return;
    const critic = listeningCritic || system.includes('Teaching review role: critic.');
    if (!critic && !system.includes('Teaching review role: adjudicator.')) return;
    return {
      items: input.items.map((item) => ({
        index: item.index,
        ...(critic ? { findings: [] } : { criticDecisions: [], newFindings: [] }),
        ...(system.startsWith('Independently review reading') && {
          answerSupport: readingSupport(item),
        }),
        ...(input.listeningUnits && item.index === 0 && listeningWitness(input, critic)),
      })),
    };
  }
}
