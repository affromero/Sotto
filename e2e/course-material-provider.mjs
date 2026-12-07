const focuses = [
  {
    sentence: 'Die Fahrkarten werden am Schalter verkauft.',
    localId: 'station-passive',
    title: 'Passive at the ticket counter',
    description: 'Describe what happens to tickets with werden and a past participle.',
    grammarKeys: ['passiv-praesens'],
  },
  {
    sentence: 'Der Zug ist schon angekommen.',
    localId: 'station-perfect',
    title: 'Arriving in the perfect tense',
    description: 'Describe a completed arrival with sein and a past participle.',
    grammarKeys: [],
  },
];

export function courseMaterialProviderFixture(system, user) {
  if (!system.startsWith('Discover precise teaching focuses and original class headings')) return;
  const input = JSON.parse(user);
  const source = input.primary.source;
  const text = input.sources.find(
    ({ unitId, role }) => unitId === input.unitId && role === 'PRIMARY'
  )?.text;
  const known = text && focuses.find(({ sentence }) => text.includes(sentence));
  if (!known) throw new Error('Unexpected browser material-analysis source');
  const { sentence, localId, title, description, grammarKeys } = known;
  const prefix = text.slice(0, text.indexOf(sentence));
  const codePointStart = source.codePointStart + [...prefix].length;
  const utf8ByteStart = source.utf8ByteStart + Buffer.byteLength(prefix);
  return {
    schemaVersion: 1,
    analysisIdentityDigest: input.analysisIdentityDigest,
    unitId: input.unitId,
    inputDigest: input.inputDigest,
    coverage: {
      chunkSha256: source.chunkSha256,
      codePointStart: source.codePointStart,
      codePointEnd: source.codePointEnd,
    },
    headings: [],
    focuses: [
      {
        kind: 'GRAMMAR',
        localId,
        title,
        description,
        heading: null,
        communicativeIntent: null,
        grammarKeys,
        objectiveIds: [],
        groupIds: [],
        continuation: null,
        citations: [
          {
            unitId: input.unitId,
            sourceKind: source.sourceKind,
            sourceId: source.sourceId,
            sourceSha256: source.sourceSha256,
            materialId: source.materialId,
            runId: source.runId,
            streamId: source.streamId,
            pageNumber: source.pageNumber,
            origin: source.origin,
            chunkIndex: source.chunkIndex,
            chunkSha256: source.chunkSha256,
            pageTextSha256: source.pageTextSha256,
            quote: sentence,
            codePointStart,
            codePointEnd: codePointStart + [...sentence].length,
            utf8ByteStart,
            utf8ByteEnd: utf8ByteStart + Buffer.byteLength(sentence),
          },
        ],
      },
    ],
  };
}
