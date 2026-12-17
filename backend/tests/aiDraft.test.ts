import { adminToken, app, request } from './helpers';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

describe('AI prediction draft generator', () => {
  it('returns a Groq draft with normalized Myanmar odds', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  tipType: 'ASIAN_HANDICAP',
                  tip: 'Home -1',
                  confidence: 72,
                  analysis:
                    'ဘော့ဒ် 1-50 တွင် တစ်ဂိုးအနိုင်က တစ်ဝက်ရှုံးမည်။ ရှမ်းယူနိုက်တက်က ပိုအားကောင်းသည်။',
                  predictedScore: '2 - 1',
                  recommendedPick: 'ရှမ်းယူနိုက်တက် -1 ရွေးပါ',
                }),
              },
            },
          ],
        }),
    }) as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/ai-draft')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        league: 'Myanmar National League',
        homeTeam: 'Shan United',
        awayTeam: 'Yangon United',
        bodyOddsRaw: '1 -80',
        bodySelection: 'HOME',
        goalTotalRaw: '2 +95',
        goalTotalSide: 'OVER',
        homeStats: 'Won 3 of last 5 at home',
        awayStats: 'Conceded in each of last 4 away games',
      });

    expect(res.status).toBe(200);
    expect(res.body.draft.provider).toBe('groq');
    expect(res.body.draft.normalized.body).toEqual({ goalLine: 1, modifierPct: -0.8 });
    expect(res.body.draft.normalized.goalTotal).toEqual({ goalLine: 2, modifierPct: 0.95 });
    expect(res.body.draft.tip).toContain('Home');
    expect(res.body.draft.confidence).toBe(72);
    expect(res.body.draft.predictedScore).toBe('2 - 1');
    expect(res.body.draft.recommendedPick).toBe('ရှမ်းယူနိုက်တက် -1 ရွေးပါ');

    const fetchMock = global.fetch as jest.Mock;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('api.groq.com/openai/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer test-groq-key');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('llama-3.3-70b-versatile');
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('rejects invalid Myanmar odds with 400', async () => {
    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/ai-draft')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        league: 'Myanmar National League',
        homeTeam: 'A',
        awayTeam: 'B',
        bodyOddsRaw: '1.5',
      });

    expect(res.status).toBe(400);
  });

  it('forbids unauthenticated requests', async () => {
    const res = await request(app).post('/api/predictions/ai-draft').send({
      league: 'L',
      homeTeam: 'A',
      awayTeam: 'B',
    });
    expect(res.status).toBe(401);
  });
});
