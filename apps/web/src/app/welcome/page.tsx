import { WelcomeFlow, type ModelMeta } from './WelcomeFlow';
import { isSelfHosted } from '@/lib/self-hosted';
import { getAiProviderMeta } from '@/lib/providers/ai-registry';
import { getProviderMeta } from '@/lib/providers/tts-registry';
import { getSttProviderMeta } from '@/lib/providers/stt-registry';
import { getAutoModelConfig } from '@/lib/auto-model-config';
import { getAgentModelOffering } from '@/lib/agent-models';
import { getLearnerOnboarding } from '@/lib/sidedoor/access/core/onboarding';
import { auth } from '@/lib/auth';
import { redirect } from 'next/navigation';

export const metadata = {
  title: 'Welcome to Sotto',
  robots: { index: false, follow: false },
};

// The self-hosted installation key comes from the live database and must not be
// resolved while the production image is being built.
export const dynamic = 'force-dynamic';

/**
 * Registry-sourced model lists for the wizard's model pickers. Keyed by the
 * backend provider ids the wizard maps to (AI key → anthropic/openai; cloud TTS;
 * cloud STT). Built server-side from the provider registries — never hardcoded.
 */
async function buildModelMeta(selfHosted: boolean): Promise<ModelMeta> {
  const autoConfig = selfHosted ? await getAutoModelConfig() : undefined;
  const [claudeOffering, codexOffering, agyOffering] = selfHosted
    ? await Promise.all([
        getAgentModelOffering('claude-code', { autoConfig }),
        getAgentModelOffering('codex', { autoConfig }),
        getAgentModelOffering('agy', { autoConfig }),
      ])
    : [getAiProviderMeta('claude-code'), getAiProviderMeta('codex'), getAiProviderMeta('agy')];
  const opt = <T extends { id: string; displayName: string }>(models: T[]) =>
    models.map((m) => ({ id: m.id, label: m.displayName }));
  return {
    ai: {
      anthropic: opt(getAiProviderMeta('anthropic').models),
      openai: opt(getAiProviderMeta('openai').models),
      // Backs the CLI (claude-code) model picker: haiku/sonnet/opus.
      'claude-code': opt(claudeOffering.models),
      codex: opt(codexOffering.models),
      agy: opt(agyOffering.models),
      // Cloud LLM cards.
      xai: opt(getAiProviderMeta('xai').models),
      deepseek: opt(getAiProviderMeta('deepseek').models),
      meta: opt(getAiProviderMeta('meta').models),
      mistral: opt(getAiProviderMeta('mistral').models),
      groq: opt(getAiProviderMeta('groq').models),
      nvidia: opt(getAiProviderMeta('nvidia').models),
    },
    tts: {
      elevenlabs: opt(getProviderMeta('elevenlabs').models),
      google: opt(getProviderMeta('google').models),
      qwen: opt(getProviderMeta('qwen').models),
      openai: opt(getProviderMeta('openai').models),
      cartesia: opt(getProviderMeta('cartesia').models),
      fish: opt(getProviderMeta('fish').models),
      hume: opt(getProviderMeta('hume').models),
      deepgram: opt(getProviderMeta('deepgram').models),
      rime: opt(getProviderMeta('rime').models),
      playht: opt(getProviderMeta('playht').models),
    },
    stt: {
      openai: opt(getSttProviderMeta('openai').models),
      google: opt(getSttProviderMeta('google').models),
      deepgram: opt(getSttProviderMeta('deepgram').models),
      assemblyai: opt(getSttProviderMeta('assemblyai').models),
      elevenlabs: opt(getSttProviderMeta('elevenlabs').models),
      cartesia: opt(getSttProviderMeta('cartesia').models),
      groq: opt(getSttProviderMeta('groq').models),
      gladia: opt(getSttProviderMeta('gladia').models),
      speechmatics: opt(getSttProviderMeta('speechmatics').models),
    },
  };
}

export default async function WelcomePage() {
  const selfHosted = isSelfHosted();
  const session = selfHosted ? await auth() : null;
  if (selfHosted && !session?.user) redirect('/access');
  const onboardingResumeKey = session?.user
    ? (await getLearnerOnboarding(session.user.id)).resumeKey
    : undefined;

  return (
    <WelcomeFlow
      initialConfig={{ selfHosted, isOwner: session?.isOwner ?? false, onboardingResumeKey }}
      modelMeta={await buildModelMeta(selfHosted)}
    />
  );
}
