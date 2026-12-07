import request from 'supertest';
import { app } from '../src/app';

export { app, request };

let counter = 0;

export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}@test.local`;
}

export const ADMIN_EMAIL = 'admin@footballtips.local';
export const ADMIN_PASSWORD = 'Admin@12345';

export async function registerUser(
  email = uniqueEmail(),
  password = 'Password123'
): Promise<{ token: string; user: any; email: string; password: string }> {
  const res = await request(app).post('/api/auth/register').send({ email, password });
  if (res.status !== 201) {
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { ...res.body, email, password };
}

export async function login(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) {
    throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.token as string;
}

export async function adminToken(): Promise<string> {
  return login(ADMIN_EMAIL, ADMIN_PASSWORD);
}

export function auth(token: string): [string, string] {
  return ['Authorization', `Bearer ${token}`];
}

export function futureKickoff(days = 1): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export async function createPrediction(
  token: string,
  overrides: Record<string, unknown> = {}
): Promise<any> {
  const res = await request(app)
    .post('/api/predictions')
    .set('Authorization', `Bearer ${token}`)
    .send({
      league: 'Myanmar National League',
      homeTeam: 'Home FC',
      awayTeam: 'Away FC',
      kickoff: futureKickoff(),
      tipType: 'HOME_WIN',
      tip: 'Home to win',
      confidence: 70,
      analysis: 'Full premium analysis text',
      isFree: false,
      ...overrides,
    });
  if (res.status !== 201) {
    throw new Error(`createPrediction failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.prediction;
}
