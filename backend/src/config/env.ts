import dotenv from 'dotenv';

dotenv.config();

export type AiProvider = 'groq' | 'openai' | 'anthropic' | 'mock';

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const databaseUrl = process.env.DATABASE_URL ?? 'file:./dev.db';
const jwtSecret = process.env.JWT_SECRET ?? 'dev-insecure-secret';
const weakJwtSecrets = new Set(['dev-insecure-secret', 'change-me-in-production', 'test-secret']);

if (nodeEnv === 'production') {
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new Error('DATABASE_URL must be a PostgreSQL connection string in production');
  }
  if (jwtSecret.length < 32 || weakJwtSecrets.has(jwtSecret)) {
    throw new Error('JWT_SECRET must be a strong unique value (32+ chars) in production');
  }
}

export const env = {
  nodeEnv,
  port: Number(process.env.PORT ?? 4000),
  databaseUrl,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  adminEmail: process.env.ADMIN_EMAIL ?? 'admin@footballtips.local',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'Admin@12345',
  uploadDir:
    process.env.UPLOAD_DIR ??
    (process.env.VERCEL ? '/tmp/football-tips-receipts' : 'uploads/receipts'),
  // Shared secret that lets GitHub Actions / external cron wake up the
  // auto-pilot without a human admin login token.
  systemSyncToken: process.env.SYSTEM_SYNC_TOKEN ?? '',
  ai: {
    provider: (process.env.AI_PROVIDER ?? 'groq') as AiProvider,
    groqApiKey: process.env.GROQ_API_KEY ?? '',
    groqBaseUrl: (process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    groqModel: process.env.GROQ_MODEL ?? 'qwen/qwen3.8-27b',
    groqPredictionModel: process.env.GROQ_PREDICTION_MODEL ?? 'llama-3.3-70b-versatile',
    groqRetryBaseMs: positiveNumber(process.env.GROQ_RETRY_BASE_MS, 8000),
    openaiApiKey: process.env.OPENAI_API_KEY ?? '',
    openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
    anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-latest',
  },
  football: {
    provider: process.env.FOOTBALL_PROVIDER ?? 'football-data',
    apiKey: process.env.FOOTBALL_DATA_API_KEY ?? process.env.FOOTBALL_API_KEY ?? '',
    apiBase: (process.env.FOOTBALL_API_BASE ?? 'https://api.football-data.org/v4').replace(/\/$/, ''),
    espnApiBase: (process.env.ESPN_API_BASE ??
      'https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard').replace(/\/$/, ''),
    finishedLookbackDays: positiveNumber(process.env.FOOTBALL_FINISHED_LOOKBACK_DAYS, 10),
    resultCheckIntervalMinutes: positiveNumber(process.env.RESULT_CHECK_INTERVAL_MINUTES, 15),
  },
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
    channelId: process.env.TELEGRAM_CHANNEL_ID ?? '',
    adminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID ?? '',
    freeChannelId: process.env.TELEGRAM_FREE_CHANNEL_ID ?? '',
  },
  payment: {
    kpayNumber: process.env.KPAY_NUMBER ?? '',
    kpayName: process.env.KPAY_NAME ?? '',
    wavepayNumber: process.env.WAVEPAY_NUMBER ?? '',
    wavepayName: process.env.WAVEPAY_NAME ?? '',
  },
};
