import type { GenerationFailure } from '@/lib/classes/quality/generation-failure';
import type { TeachingFailure } from '@/lib/classes/quality/teaching-failure';

interface FormattedFinding {
  issue: string;
  fieldPath: string[];
  quote: string;
  rule: string;
  defect: string;
  correction: string | null;
  counterexample: string | null;
}

interface FormattedCriticDecision {
  findingIndex: number;
  decision: string;
  reason: string;
  criticRule?: string;
  criticDefect?: string;
  criticQuote?: string;
}

interface FormattedBlindQuestion {
  index: number;
  rejected: boolean;
  question: string | null;
  options: string[] | null;
  keyedIndex: number | null;
  keyedOption: string | null;
  verifierSelectedIndices: number[];
  verifierSelectedOptions: string[] | null;
  issues: string[];
  explanation: string | null;
  passageRef: string | null;
}

interface FormattedTeachingItem {
  index: number;
  addressLabel?: string;
  acceptable: boolean;
  issues: string[];
  feedback: string[];
  summary: {
    question?: string;
    options?: string[];
    correctIndex?: number;
    explanation?: string;
    passageRef?: string;
    task?: string;
    targetPhrase?: string;
    translation?: string;
    title?: string;
    preview?: string;
  };
  findings: FormattedFinding[];
  criticDecisions: FormattedCriticDecision[];
}

export interface FormattedReviewDiagnostic {
  reviewType:
    'blind_section' | 'teaching_review' | 'intro_review' | 'listening_diagnostic' | 'omitted';
  kind: TeachingFailure['kind'];
  exerciseMode?: string;
  candidateOmitted: boolean;
  passage?: string | null;
  passageAcceptable?: boolean;
  passageFeedback?: Array<{ quote: string; reason: string }>;
  sectionIssues?: string[];
  blindQuestions?: FormattedBlindQuestion[];
  teachingItems?: FormattedTeachingItem[];
}

export interface FormattedStageDiagnostic {
  stage?: 'grammar' | 'reading' | 'listening' | 'writing';
  category: GenerationFailure['category'];
  subscriptionPause?: { reason: 'reserve' | 'unavailable'; resetAt: string | null };
  reviews: FormattedReviewDiagnostic[];
  attemptFailures: Array<{
    attempt: number;
    kind: string;
    type: 'structure' | 'teaching';
    structureIssues?: Array<{ code: string; index?: number }>;
    teachingReviews?: FormattedReviewDiagnostic[];
  }>;
  protocolEvidence: Array<{
    kind: string;
    role: string;
    offset: number;
    reason: string;
    pathCodes: string[];
    payloadSha256: string;
    payloadOmitted: boolean;
    responseSnippet: string | null;
  }>;
}

export interface FormattedFailureDiagnostics {
  category: GenerationFailure['category'];
  primary: FormattedStageDiagnostic;
  stages: FormattedStageDiagnostic[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function asNumberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === 'number' && Number.isInteger(item))
    : [];
}

function extractItemSummary(raw: unknown): FormattedTeachingItem['summary'] {
  const obj = asRecord(raw);
  if (!obj) return raw === undefined ? {} : { preview: String(raw).slice(0, 240) };
  const target = asRecord(obj.fields) ?? obj;
  const question = asString(target.question);
  const options = Array.isArray(target.options)
    ? target.options.filter((opt): opt is string => typeof opt === 'string')
    : undefined;
  const correctIndex =
    typeof target.correctIndex === 'number' && Number.isInteger(target.correctIndex)
      ? target.correctIndex
      : undefined;
  const explanation = asString(target.explanation);
  const passageRef = asString(target.passageRef);
  const task = asString(target.task);
  const targetPhrase = asString(target.targetPhrase);
  const translation = asString(target.translation);
  const title = asString(target.title);
  if (question || options || task || targetPhrase || title || explanation) {
    return {
      ...(question ? { question } : {}),
      ...(options?.length ? { options } : {}),
      ...(correctIndex !== undefined ? { correctIndex } : {}),
      ...(explanation ? { explanation } : {}),
      ...(passageRef ? { passageRef } : {}),
      ...(task ? { task } : {}),
      ...(targetPhrase ? { targetPhrase } : {}),
      ...(translation ? { translation } : {}),
      ...(title ? { title } : {}),
    };
  }
  const serialized = JSON.stringify(target);
  return { preview: serialized.length > 280 ? `${serialized.slice(0, 280)}…` : serialized };
}

function parseFindings(raw: unknown): FormattedFinding[] {
  if (!Array.isArray(raw)) return [];
  const findings: FormattedFinding[] = [];
  for (const entry of raw) {
    const obj = asRecord(entry);
    if (!obj) continue;
    const issue = asString(obj.issue);
    const rule = asString(obj.rule);
    const defect = asString(obj.defect);
    if (!issue || !rule || !defect) continue;
    findings.push({
      issue,
      fieldPath: asStringArray(obj.fieldPath),
      quote: typeof obj.quote === 'string' ? obj.quote : '',
      rule,
      defect,
      correction: typeof obj.correction === 'string' ? obj.correction : null,
      counterexample: typeof obj.counterexample === 'string' ? obj.counterexample : null,
    });
  }
  return findings;
}

function extractPacketDetailsForIndex(
  packets: unknown,
  globalIndex: number
): { findings: FormattedFinding[]; criticDecisions: FormattedCriticDecision[] } {
  if (!Array.isArray(packets)) return { findings: [], criticDecisions: [] };
  for (const rawPacket of packets) {
    const packet = asRecord(rawPacket);
    if (!packet) continue;
    const offset = typeof packet.offset === 'number' ? packet.offset : 0;
    const adjudicator = asRecord(packet.adjudicator);
    const adjItems = Array.isArray(adjudicator?.items) ? adjudicator.items : [];
    const localIndex = globalIndex - offset;
    const adjItem = adjItems.map(asRecord).find((entry) => entry && entry.index === localIndex);
    if (!adjItem) continue;

    const critic = asRecord(packet.critic);
    const criticItems = Array.isArray(critic?.items) ? critic.items : [];
    const criticItem = criticItems
      .map(asRecord)
      .find((entry) => entry && entry.index === localIndex);
    const criticFindings = parseFindings(criticItem?.findings);

    const criticDecisions: FormattedCriticDecision[] = [];
    if (Array.isArray(adjItem.criticDecisions)) {
      for (const rawDecision of adjItem.criticDecisions) {
        const dec = asRecord(rawDecision);
        if (!dec || typeof dec.findingIndex !== 'number') continue;
        const matched = criticFindings[dec.findingIndex];
        criticDecisions.push({
          findingIndex: dec.findingIndex,
          decision: asString(dec.decision) ?? 'unknown',
          reason: asString(dec.reason) ?? '',
          ...(matched
            ? {
                criticRule: matched.rule,
                criticDefect: matched.defect,
                criticQuote: matched.quote,
              }
            : {}),
        });
      }
    }
    return {
      findings: parseFindings(adjItem.findings),
      criticDecisions,
    };
  }
  return { findings: [], criticDecisions: [] };
}

function formatSingleReview(
  kind: TeachingFailure['kind'],
  review: TeachingFailure['reviews'][number]
): FormattedReviewDiagnostic {
  const verdictItems = review.verdict.items;
  if (review.candidate === null) {
    return {
      reviewType: 'omitted',
      kind,
      candidateOmitted: true,
      teachingItems: verdictItems.map((item) => ({
        index: item.index,
        acceptable: item.acceptable,
        issues: [...item.issues],
        feedback: [...item.feedback],
        summary: {},
        findings: [],
        criticDecisions: [],
      })),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(review.candidate);
  } catch {
    return {
      reviewType: 'omitted',
      kind,
      candidateOmitted: true,
      teachingItems: verdictItems.map((item) => ({
        index: item.index,
        acceptable: item.acceptable,
        issues: [...item.issues],
        feedback: [...item.feedback],
        summary: {},
        findings: [],
        criticDecisions: [],
      })),
    };
  }

  const obj = asRecord(parsed);
  if (obj && obj.reviewType === 'blind_section') {
    const blindVerdict = asRecord(obj.blindVerdict);
    const verdictQuestions = Array.isArray(blindVerdict?.questions)
      ? blindVerdict.questions
          .map(asRecord)
          .filter((entry): entry is Record<string, unknown> => entry !== null)
      : [];
    const rawQuestions = Array.isArray(obj.questions) ? obj.questions.map(asRecord) : null;
    const sectionIssues = asStringArray(blindVerdict?.issues);
    const passageAcceptable = blindVerdict?.passageAcceptable === true;
    const passageFeedback = Array.isArray(blindVerdict?.passageFeedback)
      ? blindVerdict.passageFeedback
          .map(asRecord)
          .filter((entry): entry is Record<string, unknown> => entry !== null)
          .map((entry) => ({
            quote: typeof entry.quote === 'string' ? entry.quote : '',
            reason: typeof entry.reason === 'string' ? entry.reason : '',
          }))
      : [];

    const blindQuestions: FormattedBlindQuestion[] = verdictQuestions.map((row) => {
      const index = typeof row.index === 'number' ? row.index : 0;
      const source = rawQuestions?.[index] ?? null;
      const options = Array.isArray(source?.options)
        ? source.options.filter((opt): opt is string => typeof opt === 'string')
        : null;
      const keyedIndex =
        typeof source?.correctIndex === 'number' && Number.isInteger(source.correctIndex)
          ? source.correctIndex
          : null;
      const verifierSelectedIndices = asNumberArray(row.acceptableOptionIndices);
      const issues = new Set<string>(asStringArray(row.issues));
      if (verifierSelectedIndices.length !== 1) issues.add('ambiguous');
      else if (keyedIndex !== null && verifierSelectedIndices[0] !== keyedIndex)
        issues.add('incorrect_key');
      return {
        index,
        rejected: issues.size > 0 || !passageAcceptable || sectionIssues.length > 0,
        question: asString(source?.question) ?? null,
        options,
        keyedIndex,
        keyedOption:
          options && keyedIndex !== null && keyedIndex >= 0 && keyedIndex < options.length
            ? options[keyedIndex]!
            : null,
        verifierSelectedIndices,
        verifierSelectedOptions: options
          ? verifierSelectedIndices
              .filter((idx) => idx >= 0 && idx < options.length)
              .map((idx) => options[idx]!)
          : null,
        issues: [...issues],
        explanation: asString(source?.explanation) ?? null,
        passageRef: asString(source?.passageRef) ?? null,
      };
    });

    return {
      reviewType: 'blind_section',
      kind,
      candidateOmitted: obj.omitted === 'size_limit' || rawQuestions === null,
      passage: typeof obj.transcript === 'string' ? obj.transcript : null,
      passageAcceptable,
      passageFeedback,
      sectionIssues,
      blindQuestions,
    };
  }

  const envelope = Array.isArray(parsed) ? asRecord(parsed[0]) : obj;
  if (envelope && envelope.reviewContract === 'listening_candidate_diagnostic') {
    return {
      reviewType: 'listening_diagnostic',
      kind,
      candidateOmitted: true,
      teachingItems: verdictItems.map((item) => ({
        index: item.index,
        acceptable: item.acceptable,
        issues: [...item.issues],
        feedback: [...item.feedback],
        summary: {},
        findings: [],
        criticDecisions: [],
      })),
    };
  }

  if (envelope && Array.isArray(envelope.addresses) && Array.isArray(envelope.reviewPackets)) {
    const addresses = envelope.addresses.map(asRecord);
    return {
      reviewType: 'intro_review',
      kind,
      candidateOmitted: false,
      teachingItems: verdictItems.map((item) => {
        const addr = addresses[item.index];
        const field = asString(addr?.field) ?? `item ${item.index}`;
        const addrIndex = typeof addr?.index === 'number' ? `[${addr.index}]` : '';
        const packetDetails = extractPacketDetailsForIndex(envelope.reviewPackets, item.index);
        return {
          index: item.index,
          addressLabel: `${field}${addrIndex}`,
          acceptable: item.acceptable,
          issues: [...item.issues],
          feedback: [...item.feedback],
          summary: {},
          ...packetDetails,
        };
      }),
    };
  }

  const items = Array.isArray(envelope?.items) ? envelope.items : [];
  const packets = envelope?.reviewPackets;
  const exerciseMode = asString(envelope?.exerciseMode);
  const firstItemObj = asRecord(items[0]);
  const passage = asString(firstItemObj?.passageText) ?? null;

  return {
    reviewType: 'teaching_review',
    kind,
    ...(exerciseMode ? { exerciseMode } : {}),
    candidateOmitted: false,
    ...(passage ? { passage } : {}),
    teachingItems: verdictItems.map((item) => ({
      index: item.index,
      acceptable: item.acceptable,
      issues: [...item.issues],
      feedback: [...item.feedback],
      summary: extractItemSummary(items[item.index]),
      ...extractPacketDetailsForIndex(packets, item.index),
    })),
  };
}

function formatTeachingFailure(failure: TeachingFailure | undefined): FormattedReviewDiagnostic[] {
  if (!failure) return [];
  return failure.reviews.map((review) => formatSingleReview(failure.kind, review));
}

function formatDetail(
  detail: Omit<GenerationFailure, 'stages'>,
  stage?: 'grammar' | 'reading' | 'listening' | 'writing'
): FormattedStageDiagnostic {
  return {
    ...(stage ? { stage } : {}),
    category: detail.category,
    ...(detail.subscriptionPause ? { subscriptionPause: detail.subscriptionPause } : {}),
    reviews: formatTeachingFailure(detail.teachingFailure),
    attemptFailures: (detail.attemptFailures ?? []).map((entry) =>
      entry.type === 'structure'
        ? {
            attempt: entry.attempt,
            kind: entry.kind,
            type: 'structure' as const,
            structureIssues: entry.issues.map((issue) => ({
              code: issue.code,
              ...(issue.index !== undefined ? { index: issue.index } : {}),
            })),
          }
        : {
            attempt: entry.attempt,
            kind: entry.failure.kind,
            type: 'teaching' as const,
            teachingReviews: formatTeachingFailure(entry.failure),
          }
    ),
    protocolEvidence: (detail.protocolEvidence ?? []).map((entry) => {
      let responseSnippet: string | null = null;
      if (entry.payload.json) {
        try {
          const parsedPayload = asRecord(JSON.parse(entry.payload.json));
          const rawResponse =
            typeof parsedPayload?.response === 'string'
              ? parsedPayload.response
              : entry.payload.json;
          responseSnippet =
            rawResponse.length > 400 ? `${rawResponse.slice(0, 400)}…` : rawResponse;
        } catch {
          responseSnippet =
            entry.payload.json.length > 400
              ? `${entry.payload.json.slice(0, 400)}…`
              : entry.payload.json;
        }
      }
      return {
        kind: entry.kind,
        role: entry.role,
        offset: entry.offset,
        reason: entry.reason,
        pathCodes: [...entry.pathCodes],
        payloadSha256: entry.payload.sha256,
        payloadOmitted: entry.payload.omitted === 'size_limit',
        responseSnippet,
      };
    }),
  };
}

/** Transform stored LearningFailure snapshots into operator-readable diagnostics. */
export function formatLearningFailureDiagnostics(
  failure: GenerationFailure
): FormattedFailureDiagnostics {
  return {
    category: failure.category,
    primary: formatDetail(failure),
    stages: (failure.stages ?? []).map((stage) => formatDetail(stage, stage.stage)),
  };
}
