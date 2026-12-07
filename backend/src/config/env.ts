import dotenv from 'dotenv';

dotenv.config();

export type AiProvider = 'mock' | 'openai' | 'anthropic';

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'file:./dev.db',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-insecure-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  adminEmail: process.env.ADMIN_EMAIL ?? 'admin@footballtips.local',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'Admin@12345',
  uploadDir: process.env.UPLOAD_DIR ?? 'uploads/receipts',
  ai: {
    provider: (process.env.AI_PROVIDER ?? 'mock') as AiProvider,
    openaiApiKey: process.env.OPENAI_API_KEY ?? '',
    openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
    anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-latest',
  },
};
