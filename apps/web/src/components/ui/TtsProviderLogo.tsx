/**
 * SVG logos for TTS provider companies.
 * Used in settings BYOK cards, landing page, and generation flow.
 */

interface TtsProviderLogoProps {
  provider:
    | 'meta'
    | 'elevenlabs'
    | 'openai'
    | 'cartesia'
    | 'fish'
    | 'hume'
    | 'fal'
    | 'replicate'
    | 'minimax'
    | 'mistral'
    | 'kokoro'
    | 'local'
    | 'anthropic'
    | 'google'
    | 'qwen'
    | 'together'
    | 'deepgram'
    | 'assemblyai'
    | 'groq'
    | 'gladia'
    | 'speechmatics'
    | 'xai'
    | 'deepseek'
    | 'nvidia'
    | 'rime'
    | 'playht'
    | 'claude-code'
    | 'codex'
    | 'agy';
  size?: number;
  className?: string;
}

export function TtsProviderLogo({ provider, size = 24, className }: TtsProviderLogoProps) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    className,
    'aria-label': `${PROVIDER_NAMES[provider]} logo`,
    role: 'img' as const,
  };

  switch (provider) {
    case 'elevenlabs':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#1A1A2E" />
          <path d="M8 6v12" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M12 6v12" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M16 6v12" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      );
    case 'openai':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#000" />
          <path
            d="M12 4.5c-1.5 0-2.8.7-3.6 1.7C7.2 6.5 6.3 7.5 6.3 8.8c0 .9.3 1.7.8 2.3-.5.6-.8 1.4-.8 2.3 0 1.3.9 2.3 2.1 2.6.8 1 2.1 1.7 3.6 1.7s2.8-.7 3.6-1.7c1.2-.3 2.1-1.3 2.1-2.6 0-.9-.3-1.7-.8-2.3.5-.6.8-1.4.8-2.3 0-1.3-.9-2.3-2.1-2.6C14.8 5.2 13.5 4.5 12 4.5z"
            stroke="#fff"
            strokeWidth="1.2"
          />
        </svg>
      );
    case 'cartesia':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#0F172A" />
          <circle cx="12" cy="12" r="5" stroke="#38BDF8" strokeWidth="1.5" />
          <circle cx="12" cy="12" r="2" fill="#38BDF8" />
          <path
            d="M12 3v4M12 17v4M3 12h4M17 12h4"
            stroke="#38BDF8"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'hume':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#FF6B35" />
          <path
            d="M7 9c0-1.7 1.3-3 3-3h4c1.7 0 3 1.3 3 3v6c0 1.7-1.3 3-3 3h-4c-1.7 0-3-1.3-3-3V9z"
            stroke="#fff"
            strokeWidth="1.5"
          />
          <circle cx="10" cy="11" r="1" fill="#fff" />
          <circle cx="14" cy="11" r="1" fill="#fff" />
          <path
            d="M10 14.5c.4.3 1.2.5 2 .5s1.6-.2 2-.5"
            stroke="#fff"
            strokeWidth="1"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'fal':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#6366F1" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="11"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            fal
          </text>
        </svg>
      );
    case 'replicate':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#262626" />
          <path d="M8 7h8v2H8zM8 11h6v2H8zM8 15h8v2H8z" fill="#fff" />
        </svg>
      );
    case 'minimax':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#1A1A2E" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#4FC3F7"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            MM
          </text>
        </svg>
      );
    case 'mistral':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#FF7000" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="9"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            M
          </text>
        </svg>
      );
    case 'anthropic':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#D4A574" />
          <path
            d="M12 5l-5.5 14h2.8l1.1-3h7.2l1.1 3h2.8L12 5zm-0.6 8.5L12 11l.6 2.5h-1.2z"
            fill="#3D2B1F"
          />
        </svg>
      );
    case 'google':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#4285F4" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="9"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            G
          </text>
        </svg>
      );
    case 'together':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#0EA5E9" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="9"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            T
          </text>
        </svg>
      );
    case 'deepgram':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#13EF93" />
          <path d="M8 8h8v2H8zM8 12h6v2H8zM8 16h4v2H8z" fill="#000" />
        </svg>
      );
    case 'assemblyai':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#1651F5" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="9"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            AI
          </text>
        </svg>
      );
    case 'qwen':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="5" fill="#5947c7" />
          <text
            x="12"
            y="17"
            textAnchor="middle"
            fill="#fff"
            fontSize="15"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            Q
          </text>
        </svg>
      );
    case 'groq':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#F55036" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            Gq
          </text>
        </svg>
      );
    case 'gladia':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#5B21B6" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            Gl
          </text>
        </svg>
      );
    case 'speechmatics':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#0B1F3A" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#3DD6C4"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            Sm
          </text>
        </svg>
      );
    case 'xai':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#000" />
          <path d="M7 7l10 10M17 7L7 17" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'deepseek':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#4D6BFE" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            DS
          </text>
        </svg>
      );
    case 'nvidia':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#76B900" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            NV
          </text>
        </svg>
      );
    case 'rime':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#111827" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#A78BFA"
            fontSize="8"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            Ri
          </text>
        </svg>
      );
    case 'playht':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#FA5560" />
          <path d="M9 7l8 5-8 5V7z" fill="#fff" />
        </svg>
      );
    case 'claude-code':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#D4A574" />
          <path
            d="M7.5 8.5l-2 3.5 2 3.5M16.5 8.5l2 3.5-2 3.5M13.5 7l-3 10"
            stroke="#3D2B1F"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      );
    case 'codex':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#0B0B0B" />
          <path
            d="M7 9l-2.5 3L7 15M17 9l2.5 3L17 15M13.5 8l-3 8"
            stroke="#fff"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      );
    case 'agy':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="#1F4DD8" />
          <path
            d="M12 5.5 17.5 17h-2.4l-1.1-2.5h-4L8.9 17H6.5L12 5.5Zm0 4.3-1.2 2.9h2.4L12 9.8Z"
            fill="#fff"
          />
        </svg>
      );
    case 'kokoro':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="var(--color-accent)" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#fff"
            fontSize="9"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            K
          </text>
        </svg>
      );
    case 'meta':
      return (
        <svg {...props}>
          <path
            d="M12 12C8 3 3 5 3 13c0 7 5 6 9-1s9-8 9 1c0 7-5 6-9-1Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
        </svg>
      );
    case 'fish':
      return (
        <svg {...props}>
          <path d="M5 12c3-6 10-6 13 0-3 6-10 6-13 0Z" fill="currentColor" />
          <path d="m5 12-4-4v8Z" fill="currentColor" />
          <circle cx="15" cy="11" r="1" fill="var(--color-surface)" />
        </svg>
      );
    case 'local':
      return (
        <svg {...props}>
          <rect width="24" height="24" rx="4" fill="var(--color-primary)" />
          <path d="M7 7h10v10H7z" stroke="#fff" strokeWidth="1.5" />
          <path d="M10 12h4M12 10v4" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    default:
      return null;
  }
}

const PROVIDER_NAMES: Record<string, string> = {
  meta: 'Meta (Muse)',
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  cartesia: 'Cartesia',
  fish: 'Fish Audio',
  hume: 'Hume AI',
  fal: 'Fal',
  replicate: 'Replicate',
  minimax: 'MiniMax',
  mistral: 'Mistral',
  kokoro: 'Kokoro',
  local: 'Local TTS sidecar',
  anthropic: 'Anthropic',
  google: 'Google',
  qwen: 'Qwen',
  together: 'Together AI',
  deepgram: 'Deepgram',
  assemblyai: 'AssemblyAI',
  groq: 'Groq',
  gladia: 'Gladia',
  speechmatics: 'Speechmatics',
  xai: 'xAI Grok',
  deepseek: 'DeepSeek',
  nvidia: 'NVIDIA NIM',
  rime: 'Rime',
  playht: 'PlayHT',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
};
