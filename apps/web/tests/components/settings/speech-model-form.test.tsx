import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SettingsForm } from '@/app/(dashboard)/settings/SettingsForm';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const props = {
  initialName: 'Alice',
  email: 'alice@example.test',
  image: null,
  role: 'USER',
  preferredLanguage: 'de',
  speechLanguage: 'de',
  selectedTtsProvider: 'disabled',
  selectedSttProvider: 'cartesia',
  ttsProviderAvailable: false,
  sttProviderAvailable: true,
  interestCategories: [],
  selectedInterestTagIds: [],
  speechTtsProviderMeta: [],
  sttProviderMeta: [
    {
      id: 'cartesia',
      displayName: 'Cartesia',
      defaultModel: 'ink',
      models: [{ id: 'ink', displayName: 'Ink', tier: 'standard', supportedLanguages: ['de'] }],
    },
  ],
  initialPreferredTtsModel: null,
  initialPreferredSttModel: null,
  initialPreferredAiModel: null,
  initialEmailNotifications: false,
  initialPushNotifications: false,
  initialShowAgentUsageStatus: false,
};

describe('profile speech model choices', () => {
  it('leaves transcription alone on a voice edit and can restore its default after a save', async () => {
    const updates: unknown[] = [];
    const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      if (url === '/api/v1/ai-models') return Response.json({ models: [] });
      if (url !== '/api/v1/users/me') throw new Error('Unexpected request');
      updates.push(JSON.parse(String(options?.body)));
      return Response.json({});
    });
    try {
      render(
        <SettingsForm
          {...props}
          selectedTtsProvider="cartesia"
          ttsProviderAvailable
          speechTtsProviderMeta={[
            {
              id: 'cartesia',
              displayName: 'Cartesia',
              models: [
                { id: 'sonic', displayName: 'Sonic', tier: 'standard', supportedLanguages: ['de'] },
                {
                  id: 'sonic-plus',
                  displayName: 'Sonic Plus',
                  tier: 'premium',
                  supportedLanguages: ['de'],
                },
              ],
            },
          ]}
        />
      );
      const tts = screen.getByLabelText('Preferred text-to-speech model');
      const stt = screen.getByLabelText('Preferred speech-to-text model');
      const save = async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Save Speech Models' }));
        await screen.findByRole('button', { name: 'Saved' });
      };
      await userEvent.selectOptions(tts, screen.getByRole('option', { name: 'Sonic (standard)' }));
      await save();
      await userEvent.selectOptions(stt, 'ink');
      await save();
      await userEvent.selectOptions(stt, '');
      await save();
      expect(updates).toEqual([
        { preferredTtsModel: 'sonic' },
        { preferredTtsModel: 'sonic', preferredSttModel: 'ink' },
        { preferredTtsModel: 'sonic', preferredSttModel: null },
      ]);
    } finally {
      http.mockRestore();
    }
  });

  it('saves an accessible voice and pace without clearing unavailable transcription', async () => {
    let changed = true;
    const save = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === '/api/v1/ai-models') return Response.json({ models: [] });
      if (url !== '/api/v1/users/me') throw new Error('Unexpected request');
      return changed
        ? Response.json({ error: 'Speech selection changed. Reload Settings.' }, { status: 409 })
        : Response.json({ preferredTtsProvider: 'qwen' });
    });
    try {
      const rate = 'qwen-audio-3.1-tts-flash@0.85';
      render(
        <SettingsForm
          {...props}
          selectedTtsProvider="google"
          ttsProviderAvailable
          sttProviderAvailable={false}
          initialPreferredSttModel="ink"
          speechTtsProviderMeta={[
            {
              id: 'google',
              displayName: 'Gemini',
              selectable: true,
              models: [
                {
                  id: 'gemini-3.8-flash-tts',
                  displayName: 'Gemini',
                  tier: 'premium',
                  supportedLanguages: ['de'],
                },
              ],
            },
            {
              id: 'qwen',
              displayName: 'Qwen',
              selectable: true,
              models: [
                {
                  id: rate,
                  displayName: 'Qwen 0.85×',
                  tier: 'standard',
                  supportedLanguages: ['de'],
                },
              ],
            },
            { id: 'openai', displayName: 'OpenAI', selectable: false, models: [] },
          ]}
        />
      );
      expect(screen.queryByRole('option', { name: 'OpenAI' })).not.toBeInTheDocument();
      await userEvent.selectOptions(screen.getByLabelText('Text-to-speech provider'), 'qwen');
      await userEvent.selectOptions(screen.getByLabelText('Preferred text-to-speech model'), rate);
      const button = screen.getByRole('button', { name: 'Save Speech Models' });
      await userEvent.click(button);
      expect(await screen.findByText('Speech selection changed. Reload Settings.')).toBeVisible();
      const patch = save.mock.calls.find(([url]) => url === '/api/v1/users/me');
      expect(JSON.parse(String(patch?.[1]?.body))).toEqual({
        ttsProviderChange: { provider: 'qwen', expectedProvider: 'google' },
        preferredTtsModel: rate,
      });
      changed = false;
      await userEvent.click(button);
      expect(await screen.findByRole('button', { name: 'Saved' })).toBeVisible();
    } finally {
      save.mockRestore();
    }
  });

  it('filters speech models by the German course rather than the English interface preference', () => {
    render(
      <SettingsForm
        {...props}
        selectedTtsProvider="local"
        preferredLanguage="en"
        speechLanguage="de"
        ttsProviderAvailable
        speechTtsProviderMeta={[
          {
            id: 'local',
            displayName: 'Local',
            models: [
              {
                id: 'german',
                displayName: 'German voice model',
                tier: 'standard',
                supportedLanguages: ['de'],
              },
              {
                id: 'english',
                displayName: 'English voice model',
                tier: 'standard',
                supportedLanguages: ['en'],
              },
            ],
          },
        ]}
      />
    );
    expect(screen.getByRole('option', { name: 'German voice model' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /English voice model/ })).not.toBeInTheDocument();
  });
  it('labels an absent provider truthfully and cannot save a speech model', () => {
    render(<SettingsForm {...props} selectedTtsProvider={null} />);
    expect(screen.getByText('No speech provider selected')).toBeVisible();
    expect(screen.getByLabelText('Preferred text-to-speech model')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Speech Models' })).toBeDisabled();
  });
  it('shows disabled audio and prevents speech-model changes without a provider-unavailable alert', async () => {
    render(<SettingsForm {...props} />);
    expect(screen.getByLabelText('Preferred text-to-speech model')).toBeDisabled();
    expect(screen.getByLabelText('Preferred speech-to-text model')).toBeDisabled();
    expect(
      screen.getByText(
        'Text learning continues; listening and speaking are skipped until you turn audio on.'
      )
    ).toBeVisible();
    expect(screen.queryByText('Text-to-speech provider unavailable.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Speech Models' })).toBeDisabled();
  });

  it('retains the explicitly selected local model in the provider dropdown', async () => {
    render(
      <SettingsForm
        {...props}
        selectedTtsProvider="local"
        ttsProviderAvailable
        initialPreferredTtsModel="piper"
        speechTtsProviderMeta={[
          {
            id: 'local',
            displayName: 'Local',
            models: [
              { id: 'piper', displayName: 'piper', tier: 'local', supportedLanguages: ['de'] },
            ],
          },
        ]}
      />
    );
    expect(screen.getByLabelText('Preferred text-to-speech model')).toHaveValue('piper');
    await userEvent.selectOptions(screen.getByLabelText('Preferred text-to-speech model'), '');
    expect(screen.getByLabelText('Preferred text-to-speech model')).toHaveValue('');
  });
});

it('sends account deletion confirmation and shows any server refusal', async () => {
  const fetchAccount = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      Response.json({ error: 'An assessment request is already active.' }, { status: 409 })
    );
  try {
    render(<SettingsForm {...props} />);
    await userEvent.click(screen.getByRole('button', { name: /^Delete Account$/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, Delete My Account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An assessment request is already active.'
    );
    expect(fetchAccount).toHaveBeenCalledWith('/api/v1/users/me', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: '{"confirm":"DELETE"}',
    });
    expect(screen.getByRole('button', { name: 'Yes, Delete My Account' })).toBeEnabled();
  } finally {
    fetchAccount.mockRestore();
  }
});

describe('push preferences', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function pushBrowser() {
    vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'dGVzdA');
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('Notification', { permission: 'default' });
    const endpoint = 'https://push.example.com/s';
    const device = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: 'key', auth: 'auth' } }),
      unsubscribe: async () => true,
    };
    const registration = {
      pushManager: {
        subscribe: async () => device,
        getSubscription: async () => device,
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async () => registration,
        getRegistration: async () => registration,
        ready: Promise.resolve(registration),
      },
    });
  }

  it('leaves push off and shows the refusal when registration fails', async () => {
    pushBrowser();
    const saved: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/ai-models') return Response.json({ models: [] });
      if (url === '/api/v1/users/me') saved.push(JSON.parse(String(init?.body)));
      return Response.json({ subscribed: false }, { status: 400 });
    });
    render(<SettingsForm {...props} />);
    const toggle = screen.getByLabelText('Toggle push notifications');
    await userEvent.click(toggle);
    expect(
      await screen.findByText('Could not enable push notifications on this device.')
    ).toBeVisible();
    expect(toggle).not.toBeChecked();
    expect(saved).toEqual([]);
  });

  it('keeps the preference off after a failed save and can retry it', async () => {
    pushBrowser();
    let saveOk = false;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/v1/ai-models') return Response.json({ models: [] });
      if (url === '/api/v1/users/me') return new Response(null, { status: saveOk ? 204 : 503 });
      return Response.json({ subscribed: true });
    });
    render(<SettingsForm {...props} />);
    const toggle = screen.getByLabelText('Toggle push notifications');
    await userEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
    expect(toggle).not.toBeChecked();
    saveOk = true;
    await userEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('registers a new device without changing an enabled preference and reports a failed removal', async () => {
    pushBrowser();
    const saved: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/ai-models') return Response.json({ models: [] });
      if (url === '/api/v1/users/me') saved.push(JSON.parse(String(init?.body)));
      if (init?.method === 'DELETE') return new Response(null, { status: 503 });
      return Response.json({ subscribed: true });
    });
    render(<SettingsForm {...props} initialPushNotifications />);
    const toggle = screen.getByLabelText('Toggle push notifications');
    await userEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(saved).toEqual([]);
    await userEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('off for this profile');
    expect(toggle).not.toBeChecked();
    expect(saved).toEqual([{ pushNotifications: false }]);
  });
});
