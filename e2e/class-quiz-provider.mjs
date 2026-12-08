const names = ['Petra', 'Lukas', 'Greta', 'Paul', 'Hanna'];
const correctChoices = names.map((name) => `Hallo, ${name}!`);
const questionStem = (name) => `Which sentence greets ${name}?`;

const topicMarkerQuestions = [
  {
    taskContext: 'You are talking about Tanaka. Fill in the particle that marks the topic.',
    question: '田中さん_____先生です。',
    options: ['は', 'を', 'に', 'の'],
    explanation: 'は marks 田中さん as the topic. 先生 tells us what Tanaka does.',
  },
  {
    taskContext:
      'A friend asks about your room. Choose the sentence that makes the room the topic.',
    question: 'Which sentence means “My room is small”?',
    options: [
      '私の部屋は小さいです。',
      '私の部屋は広いです。',
      '私の部屋も小さいです。',
      '私は小さい部屋にいます。',
    ],
    explanation:
      'は marks 私の部屋 as the topic, and 小さい describes it as small. も means “also.”',
  },
  {
    taskContext:
      'You are describing your father. Replace the wrong particle with the topic marker.',
    question: '父を医者です。 Which sentence fixes the particle after 父?',
    options: ['父は医者です。', '父の医者です。', '父に医者です。', '父で医者です。'],
    explanation:
      '父 is the topic, so use は. を marks an object of an action, which this sentence does not have.',
  },
  {
    taskContext: 'Change the topic from yourself to your younger sister. Keep the job the same.',
    question: '私は会社員です。 How would you describe your younger sister instead?',
    options: ['妹は会社員です。', '私は妹です。', '妹は学生です。', '妹の会社員です。'],
    explanation: 'Replace 私 with 妹 before は. The description 会社員です stays the same.',
  },
  {
    taskContext: 'You are explaining what Aya studies. Identify the topic marked by the particle.',
    question: 'あやさんは日本語を勉強します。 Who or what is the topic?',
    options: ['あやさん', '日本語', '勉強', '日本'],
    explanation:
      'は follows あやさん. 日本語 is what she studies and is followed by the object marker を.',
  },
];

function expectedChoice(question) {
  if (typeof question !== 'string') return;
  const topicMarker = topicMarkerQuestions.find((item) => question.endsWith(item.question));
  if (topicMarker) return topicMarker.options[0];
  const greetingIndex = names.findIndex((name) => question.endsWith(questionStem(name)));
  if (greetingIndex >= 0) return correctChoices[greetingIndex];
}

export function classQuizProviderFixture(system, user) {
  if (
    system.startsWith(
      'You are a language-lesson quiz author. Generate 5 multiple-choice questions for the grammar section of a A1 (CEFR) lesson.'
    ) &&
    system.includes('they are learning "ja" (ISO 639-1)') &&
    system.includes('Lesson objective: Mark the topic with は') &&
    system.includes('Grammar points to exercise: topic-wa')
  ) {
    return {
      passage: '',
      questions: topicMarkerQuestions.map((item) => ({ ...item, correctIndex: 0, passageRef: '' })),
    };
  }
  if (
    system.startsWith('You are a language-lesson quiz author. Generate ') &&
    system.includes('fresh mastery check after an unsuccessful exercise') &&
    system.includes('Lesson objective: Greet a friend')
  ) {
    const count = Number(
      /^You are a language-lesson quiz author\. Generate (\d+)/.exec(system)?.[1]
    );
    if (!Number.isSafeInteger(count) || count < 1 || count > names.length)
      throw new Error('Unexpected retry quiz count');
    if (!system.includes('Choose the greeting (grammar).') || !system.includes('"missedQuestions"'))
      throw new Error('The retry quiz did not include its attempted questions');
    return {
      passage: '',
      questions: names.slice(0, count).map((name, index) => ({
        taskContext: `You meet ${name} on the way to class.`,
        question: questionStem(name),
        options: [correctChoices[index], `Danke, ${name}!`, `Bitte, ${name}!`, `Tschüss, ${name}!`],
        correctIndex: 0,
        explanation: 'Hallo is used when you meet someone.',
        passageRef: '',
      })),
    };
  }
  if (
    system.startsWith('You independently evaluate ') &&
    system.includes('The skill is grammar.')
  ) {
    const input = JSON.parse(user);
    if (
      !input.questions?.length ||
      !input.questions.every(({ question }) => expectedChoice(question))
    )
      return;
    return {
      passageFindings: [],
      issues: [],
      questions: input.questions.map(({ index, question, options }) => {
        const correctIndex = options.indexOf(expectedChoice(question));
        if (correctIndex < 0) throw new Error('The expected choice was absent from blind review');
        return { index, acceptableOptionIndices: [correctIndex], issues: [] };
      }),
    };
  }
  if (system.startsWith('Independently review explanations teaching content ')) {
    const input = JSON.parse(user);
    if (!input.items?.length || !input.items.every((item) => expectedChoice(item.content.question)))
      return;
    if (system.includes('Teaching review role: critic.'))
      return { items: input.items.map(({ index }) => ({ index, findings: [] })) };
    if (system.includes('Teaching review role: adjudicator.'))
      return {
        items: input.items.map(({ index }) => ({ index, criticDecisions: [], newFindings: [] })),
      };
  }
  if (system.startsWith('Independently review what each exact exercise directly assesses,')) {
    const { inputSha256, scope, tasks } = JSON.parse(user);
    if (
      scope?.targetLang !== 'ja' ||
      scope.level !== 'A1' ||
      scope.skill !== 'GRAMMAR' ||
      scope.criteria?.length !== 1 ||
      scope.criteria[0].objectiveId !== 'ja.g.topic-wa' ||
      tasks?.length !== topicMarkerQuestions.length
    )
      return;
    return {
      inputSha256,
      items: tasks.map((task, index) => {
        const item = topicMarkerQuestions.find(
          ({ taskContext, question }) => task.question === `${taskContext}\n${question}`
        );
        if (
          !item ||
          task.kind !== 'KEYED_MULTIPLE_CHOICE' ||
          task.options?.[task.correctIndex] !== item.options[0]
        )
          throw new Error('Focused Japanese practice did not preserve the assessed task');
        return {
          index,
          objectiveId: 'ja.g.topic-wa',
          elicitationQuote: item.question,
          rationale: item.explanation,
        };
      }),
    };
  }
}
