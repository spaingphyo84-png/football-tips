import { adminToken, app, request } from './helpers';
import { reconcileSpecialMarkets } from '../src/services/aiPrediction';

function makeForm(team: string, overrides: Record<string, unknown> = {}) {
  return {
    team,
    played: 5,
    wins: 3,
    draws: 1,
    losses: 1,
    goalsFor: 9,
    goalsAgainst: 5,
    avgScored: 1.8,
    avgConceded: 1.0,
    lastResults: ['W', 'W', 'D', 'W', 'L'],
    leagueStanding: '#2 (10 pts)',
    ...overrides,
  };
}

function makeConsensus(homeProb: number, drawProb: number, awayProb: number, homeForm: any, awayForm: any) {
  return {
    homeTeam: 'Shan United',
    awayTeam: 'Yangon United',
    league: 'Myanmar National League',
    kickoff: new Date().toISOString(),
    odds: {},
    implied: {
      home: homeProb,
      draw: drawProb,
      away: awayProb,
      over: 0.55,
      under: 0.45,
      totalLine: 2.5,
      handicapLine: -0.75,
      handicapSide: 'HOME',
    },
    bookmakers: ['ESPN'],
    form: { home: homeForm, away: awayForm },
    webSnippet: null,
    sources: ['ESPN scoreboard/odds', 'football-data.org form'],
    notes: null,
  } as any;
}

const groqResponse = (payload: unknown) => ({
  ok: true,
  text: async () =>
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(payload) } }],
    }),
});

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

  it('grounds the Groq prompt in real last-5 form and bookmaker implied probabilities', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      groqResponse({
        tipType: 'ASIAN_HANDICAP',
        tip: 'Shan United =',
        confidence: 88,
        analysis: 'Shan United unbeaten in 5 and bookmakers favour home.',
        predictedScore: '2 - 0',
        recommendedPick: 'ရှမ်းယူနိုက်တက် = ရွေးပါ',
        doubleChance: '1X (Home or Draw)',
        btts: 'No (NG)',
        htFt: '1/1',
        bestSpecialMarket: 'DOUBLE_CHANCE',
      })
    ) as unknown as typeof fetch;

    const admin = await adminToken();
    const consensus = makeConsensus(
      0.62,
      0.22,
      0.16,
      makeForm('Shan United', { wins: 4, draws: 1, losses: 0, goalsFor: 11, goalsAgainst: 4, avgScored: 2.2, avgConceded: 0.8, lastResults: ['W', 'W', 'D', 'W', 'W'], leagueStanding: '#1 (13 pts)' }),
      makeForm('Yangon United', { wins: 1, draws: 1, losses: 3, goalsFor: 5, goalsAgainst: 10, avgScored: 1.0, avgConceded: 2.0, lastResults: ['L', 'D', 'L', 'W', 'L'], leagueStanding: '#6 (4 pts)' })
    );
    const res = await request(app)
      .post('/api/predictions/ai-draft')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        league: 'Myanmar National League',
        homeTeam: 'Shan United',
        awayTeam: 'Yangon United',
        bodyOddsRaw: '= -50',
        goalTotalRaw: '2 +50',
        favoriteSide: 'HOME',
        marketConsensus: consensus,
      });

    expect(res.status).toBe(200);
    expect(res.body.draft.bestSpecialMarketType).toBe('DOUBLE_CHANCE');
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(String(url)).toContain('api.groq.com/openai/v1/chat/completions');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('llama-3.3-70b-versatile');
    const system = String(body.messages[0].content);
    const user = String(body.messages[1].content);
    expect(system).toContain('HIGHEST-PROBABILITY OUTCOME ONLY');
    expect(system).toContain('Double Chance 1X');
    expect(system).toContain('>= 70%');
    expect(system).toContain('>= 90');
    expect(user).toContain('last 5 [W,W,D,W,W]');
    expect(user).toContain('#1 (13 pts)');
    expect(user).toContain('1X2 de-vig probabilities: HOME 62%');
    expect(user).toContain('Double Chance implied probability: 1X 84%');
    expect(user).toContain('Estimated BTTS rate');
  });

  describe('bestSpecialMarket win-rate priority', () => {
    it('prioritizes DOUBLE_CHANCE when one side has a clear form/odds advantage', () => {
      const consensus = makeConsensus(
        0.62, 0.22, 0.16,
        makeForm('Shan United', { wins: 4, draws: 1, losses: 0 }),
        makeForm('Yangon United', { wins: 1, draws: 1, losses: 3 })
      );
      const result = reconcileSpecialMarkets({
        predictedScore: '2 - 1',
        bestSpecialMarketType: 'BTTS',
        marketConsensus: consensus,
        confidence: 72,
      });
      expect(result.best).toBe('DOUBLE_CHANCE');
      expect(result.doubleChance).toBe('1X (Home or Draw)');
    });

    it('allows BTTS as ★ BEST only when recent scoring/conceding rate is >= 70%', () => {
      const consensus = makeConsensus(
        0.38, 0.26, 0.36,
        makeForm('Shan United', { wins: 2, draws: 1, losses: 2, avgScored: 2.2, avgConceded: 1.6 }),
        makeForm('Yangon United', { wins: 2, draws: 1, losses: 2, avgScored: 2.0, avgConceded: 1.8 })
      );
      const strong = reconcileSpecialMarkets({
        predictedScore: '2 - 1',
        bestSpecialMarketType: 'BTTS',
        marketConsensus: consensus,
        confidence: 72,
      });
      expect(strong.best).toBe('BTTS');
      expect(strong.btts).toBe('Yes (GG)');

      const weak = reconcileSpecialMarkets({
        predictedScore: '2 - 1',
        bestSpecialMarketType: 'BTTS',
        marketConsensus: makeConsensus(
          0.38, 0.26, 0.36,
          makeForm('Shan United', { avgScored: 1.0, avgConceded: 1.0 }),
          makeForm('Yangon United', { avgScored: 1.0, avgConceded: 1.0 })
        ),
        confidence: 72,
      });
      expect(weak.best).toBe('DOUBLE_CHANCE');
    });

    it('reserves HT_FT for >=90% dominant 2-0 or 3-0 projected wins', () => {
      const consensus = makeConsensus(
        0.72, 0.18, 0.10,
        makeForm('Shan United', { wins: 5, draws: 0, losses: 0 }),
        makeForm('Yangon United', { wins: 0, draws: 1, losses: 4 })
      );
      expect(reconcileSpecialMarkets({
        predictedScore: '2 - 0',
        bestSpecialMarketType: 'HT_FT',
        marketConsensus: consensus,
        confidence: 91,
      }).best).toBe('HT_FT');
      expect(reconcileSpecialMarkets({
        predictedScore: '3 - 0',
        bestSpecialMarketType: 'HT_FT',
        marketConsensus: consensus,
        confidence: 90,
      }).best).toBe('HT_FT');
      expect(reconcileSpecialMarkets({
        predictedScore: '2 - 0',
        bestSpecialMarketType: 'HT_FT',
        marketConsensus: consensus,
        confidence: 88,
      }).best).toBe('DOUBLE_CHANCE');
      expect(reconcileSpecialMarkets({
        predictedScore: '1 - 0',
        bestSpecialMarketType: 'HT_FT',
        marketConsensus: consensus,
        confidence: 91,
      }).best).toBe('DOUBLE_CHANCE');
    });
  });
});
