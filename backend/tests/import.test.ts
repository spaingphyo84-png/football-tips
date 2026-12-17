import { adminToken, app, createPrediction, request } from './helpers';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

function groqResponse(payload: unknown) {
  return {
    ok: true,
    text: async () =>
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(payload) } }],
      }),
  } as unknown as Response;
}

describe('bulk match import (Groq)', () => {
  it('extracts pasted text with one compact Groq call and builds preview drafts', async () => {
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce(
      groqResponse({
        matches: [
          {
            league: 'Myanmar National League',
            homeTeam: 'Shan United',
            awayTeam: 'Yangon United',
            kickoff: '2026-12-08T19:00:00+06:30',
            bodyOdds: '1 -80',
            goalOdds: '2 +95',
            analysis: 'Shan United hold the stronger home form at this line.',
          },
        ],
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'Shan United vs Yangon United 1-80 2+95' });

    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('groq');
    expect(res.body.usedFallback).toBe(false);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0]).toMatchObject({
      homeTeam: 'Shan United',
      awayTeam: 'Yangon United',
      bodyOddsRaw: '1-80',
      goalTotalRaw: '2+95',
      tipType: 'ASIAN_HANDICAP',
      tip: 'Shan United 1-80',
    });
    expect(String(res.body.matches[0].analysis)).toContain('Shan United hold the stronger home form at this line.');
    // Extraction is a single Groq request (no per-match draft calls).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.groq.com/openai/v1/chat/completions');

    const requestBody = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(requestBody.model).toBe('qwen/qwen3.8-27b');
    expect(requestBody.temperature).toBe(0.1);
    expect(requestBody.max_tokens).toBe(4096);
    expect(requestBody.response_format).toEqual({ type: 'json_object' });
  });

  it('merges overlapping extracted screenshots for the same Football Day fixture', async () => {
    const stamp = Date.now();
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce(
      groqResponse({
        matches: [
          {
            league: 'Overlap League',
            homeTeam: `Overlap Home FC ${stamp}`,
            awayTeam: `Overlap Away FC ${stamp}`,
            kickoff: '2026-12-08T19:00:00Z',
            bodyOdds: '1 -80',
            goalOdds: null,
            analysis: 'First screenshot.',
          },
          {
            league: 'Overlap League',
            homeTeam: `Overlap Home ${stamp}`,
            awayTeam: `Overlap Away ${stamp}`,
            kickoff: '2026-12-08T20:30:00Z',
            bodyOdds: '1 -80',
            goalOdds: null,
            analysis: 'Overlapping screenshot.',
          },
        ],
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'overlapping screenshots' });

    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0].homeTeam).toBe(`Overlap Home FC ${stamp}`);
  });

  it('infers a missing league from the clubs and keeps the highlighted away favorite', async () => {
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce(
      groqResponse({
        matches: [
          {
            league: 'Unknown',
            homeTeam: 'AC Milan',
            awayTeam: 'Juventus',
            kickoff: '2026-12-08T19:00:00Z',
            bodyOdds: '1 -80',
            favoriteSide: 'AWAY',
            goalOdds: null,
            analysis: 'Juventus are highlighted and give the line.',
          },
        ],
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'AC Milan vs Juventus' });

    expect(res.status).toBe(200);
    expect(res.body.matches[0].league).toBe('Serie A');
    expect(res.body.matches[0].favoriteSide).toBe('AWAY');
    expect(res.body.matches[0].tip).toBe('Juventus 1-80');
  });

  it('retries a Groq 429 response before succeeding', async () => {
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: { get: () => '0' },
      text: async () =>
        JSON.stringify({
          error: {
            message:
              'Rate limit reached ... Please try again in 6.72s.',
          },
        }),
    } as unknown as Response);
    fetchMock.mockResolvedValueOnce(
      groqResponse({
        matches: [
          {
            league: 'MNL',
            homeTeam: 'A',
            awayTeam: 'B',
            kickoff: '2026-12-08T19:00:00Z',
            bodyOdds: '= -85',
            goalOdds: null,
            analysis: 'Level line with a small stake penalty.',
          },
        ],
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'A vs B = -85' });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.body.matches[0].bodyOddsRaw).toBe('=-85');
    expect(String(res.body.matches[0].analysis)).toContain('Level line with a small stake penalty.');
  });

  it('cleans accidental markdown fences before parsing JSON', async () => {
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"matches":[{"league":"MNL","homeTeam":"A","awayTeam":"B","kickoff":"2026-12-08T19:00:00Z","bodyOdds":"1 +95","goalOdds":null,"analysis":"Short read."}]}\n```',
              },
            },
          ],
        }),
    } as unknown as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'A vs B 1 +95' });

    expect(res.status).toBe(200);
    expect(res.body.matches[0].bodyOddsRaw).toBe('1+95');
  });

  it('salvages truncated Groq JSON when complete match objects exist', async () => {
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"matches":[{"league":"MNL","homeTeam":"A","awayTeam":"B","kickoff":"2026-12-08T19:00:00Z","bodyOdds":"1 -80","favoriteSide":"HOME","goalOdds":"2 +95","analysis":"Short read."},{"league":"MNL","homeTeam":"C","awayTeam":"D","kickoff":"2026-12-08T20:00:00Z","bodyOdds":"= -85","favoriteSide":"AWAY","goalOdds":null,"analy',
              },
            },
          ],
        }),
    } as unknown as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'A vs B' });

    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0]).toMatchObject({ homeTeam: 'A', awayTeam: 'B', bodyOddsRaw: '1-80' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries once then returns readable error when truncated JSON has no complete match', async () => {
    const truncated = {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ choices: [{ message: { content: '{"matches":[{"league":"A",' } }] }),
    } as unknown as Response;
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce(truncated);
    fetchMock.mockResolvedValueOnce(truncated);
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .send({ text: 'A vs B' });

    expect(res.status).toBe(502);
    expect(res.body.error).toContain('incomplete or invalid JSON');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('extracts a screenshot via one compact Groq vision call', async () => {
    const fetchMock = jest.fn();
    fetchMock.mockResolvedValueOnce(
      groqResponse({
        matches: [
          {
            league: 'EPL',
            homeTeam: 'Arsenal',
            awayTeam: 'Chelsea',
            kickoff: '2026-12-08T22:00:00Z',
            bodyOdds: '0-50',
            goalOdds: '2+30',
            analysis: 'Arsenal are favoured but the level line keeps the risk low.',
          },
        ],
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/extract')
      .set('Authorization', `Bearer ${admin}`)
      .attach('image', Buffer.from('fake-image-bytes'), {
        filename: 'odds.png',
        contentType: 'image/png',
      });

    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('groq');
    expect(res.body.matches[0].homeTeam).toBe('Arsenal');
    expect(res.body.matches[0].tipType).toBe('ASIAN_HANDICAP');
    expect(res.body.matches[0].tip).toBe('Arsenal 0-50');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Ensure image payload was sent
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.model).toBe('qwen/qwen3.8-27b');
    expect(body.temperature).toBe(0.1);
    expect(body.max_tokens).toBe(4096);
    expect(body.response_format).toEqual({ type: 'json_object' });
    const content = body.messages[1].content;
    expect(Array.isArray(content)).toBe(true);
    expect(content.some((part: any) => part.type === 'image_url')).toBe(true);
  });

  it('publishes selected preview rows with normalized Myanmar odds', async () => {
    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        items: [
          {
            league: 'MNL',
            homeTeam: 'A',
            awayTeam: 'B',
            kickoff: '2026-12-08T19:00:00Z',
            tipType: 'ASIAN_HANDICAP',
            tip: 'A -1',
            confidence: 70,
            analysis: 'Reasoning',
            bodyOddsRaw: '1 -80',
            bodySelection: 'HOME',
            goalTotalRaw: '2 +95',
            goalTotalSide: 'OVER',
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.count).toBe(1);
    expect(res.body.predictions[0].bodyGoalLine).toBe(1);
    expect(res.body.predictions[0].bodyModifierPct).toBe(-0.8);
    expect(res.body.predictions[0].bodyOddsRaw).toBe('1-80');
    expect(res.body.predictions[0].goalGoalLine).toBe(2);
    expect(res.body.predictions[0].goalTotalRaw).toBe('2+95');
  });

  it('updates an existing prediction when overlapping screenshots repeat a fixture', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const publish = (overrides: Record<string, unknown>) =>
      request(app)
        .post('/api/predictions/import/publish')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          items: [
            {
              league: `Dedupe League ${stamp}`,
              homeTeam: `Dedupe Home FC ${stamp}`,
              awayTeam: `Dedupe Away FC ${stamp}`,
              kickoff: '2026-12-08T19:00:00Z',
              tipType: 'HOME_WIN',
              tip: 'Original tip',
              confidence: 70,
              analysis: 'Original analysis',
              ...overrides,
            },
          ],
        });

    const first = await publish({});
    expect(first.status).toBe(201);
    expect(first.body.count).toBe(1);
    const predictionId = first.body.predictions[0].id;

    const second = await publish({
      league: `Dedupe League Updated ${stamp}`,
      homeTeam: `Dedupe Home ${stamp}`,
      awayTeam: `Dedupe Away ${stamp}`,
      kickoff: '2026-12-08T20:30:00Z',
      tip: 'Updated tip',
      analysis: 'Updated analysis',
    });

    expect(second.status).toBe(201);
    expect(second.body.count).toBe(1);
    expect(second.body.predictions[0].id).toBe(predictionId);
    expect(second.body.predictions[0].tip).toBe('Updated tip');
    expect(second.body.predictions[0].match.league).toBe(`Dedupe League Updated ${stamp}`);

    const nextDay = await publish({
      homeTeam: `Dedupe Home ${stamp}`,
      awayTeam: `Dedupe Away ${stamp}`,
      kickoff: '2026-12-09T19:00:00Z',
    });
    expect(nextDay.status).toBe(201);
    expect(nextDay.body.count).toBe(1);
    expect(nextDay.body.predictions[0].id).not.toBe(predictionId);
  });

  it('splits a small batch by confidence and banks the highest-confidence pick', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const kickoff = '2026-12-08T19:00:00Z';
    const items = [
      { team: 'Low', confidence: 61 },
      { team: 'Top', confidence: 93 },
      { team: 'Mid', confidence: 80 },
    ].map(({ team, confidence }) => ({
      league: `Confidence Split ${stamp}`,
      homeTeam: `${team} Home ${stamp}`,
      awayTeam: `${team} Away ${stamp}`,
      kickoff,
      tipType: 'HOME_WIN',
      tip: `${team} win`,
      confidence,
      analysis: 'Reasoning',
    }));

    const res = await request(app)
      .post('/api/predictions/import/publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({ items });

    expect(res.status).toBe(201);
    const byTip = Object.fromEntries(res.body.predictions.map((p: any) => [p.tip, p]));
    // Top 3 become VIP (max 3-4 rule); remaining 1 stays FREE.
    expect(byTip['Top win'].isFree).toBe(false);
    expect(byTip['Mid win'].isFree).toBe(false);
    expect(byTip['Low win'].isFree).toBe(true);
    expect(byTip['Top win'].isBanker).toBe(true);
    expect(res.body.predictions.filter((p: any) => p.isBanker).length).toBeGreaterThanOrEqual(1);
  });

  it('makes top-confidence picks VIP and keeps the rest FREE for a 5+ match batch', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const kickoff = '2026-12-08T19:00:00Z';
    const rows = [
      { team: 'A', confidence: 60 },
      { team: 'B', confidence: 95 },
      { team: 'C', confidence: 70 },
      { team: 'D', confidence: 88 },
      { team: 'E', confidence: 75 },
    ];
    const items = rows.map(({ team, confidence }) => ({
      league: `Large Split ${stamp}`,
      homeTeam: `Home ${team} ${stamp}`,
      awayTeam: `Away ${team} ${stamp}`,
      kickoff,
      tipType: 'HOME_WIN',
      tip: `${team} win`,
      confidence,
      analysis: 'Reasoning',
    }));

    const res = await request(app)
      .post('/api/predictions/import/publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({ items });

    expect(res.status).toBe(201);
    const byTip = Object.fromEntries(res.body.predictions.map((p: any) => [p.tip, p]));
    // Top 3 become VIP for a 5-7 match batch; the rest remain FREE.
    expect(byTip['B win'].isFree).toBe(false);
    expect(byTip['D win'].isFree).toBe(false);
    expect(byTip['E win'].isFree).toBe(false);
    expect(byTip['C win'].isFree).toBe(true);
    expect(byTip['A win'].isFree).toBe(true);
    expect(byTip['B win'].isBanker).toBe(true);
    expect(byTip['B win'].confidence).toBeGreaterThanOrEqual(84);
    expect(byTip['A win'].confidence).toBeLessThanOrEqual(74);
  });

  it('keeps at least one VIP pick when only two matches are published', async () => {
    const admin = await adminToken();
    const stamp = Date.now();
    const items = ['One', 'Two'].map((team) => ({
      league: `Two Match Split ${stamp}`,
      homeTeam: `Home ${team} ${stamp}`,
      awayTeam: `Away ${team} ${stamp}`,
      kickoff: '2026-12-08T19:00:00Z',
      tipType: 'HOME_WIN',
      tip: `${team} win`,
      confidence: 80,
      analysis: 'Reasoning',
    }));

    const res = await request(app)
      .post('/api/predictions/import/publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({ items });

    expect(res.status).toBe(201);
    expect(res.body.predictions.filter((p: any) => p.isFree)).toHaveLength(1);
    expect(res.body.predictions.filter((p: any) => !p.isFree)).toHaveLength(1);
  });

  it('rejects malformed publish rows', async () => {
    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({ items: [{ league: 'L', homeTeam: 'A', awayTeam: 'B' }] });
    expect(res.status).toBe(400);
  });

  it('forbids non-admins from extracting matches', async () => {
    const res = await request(app).post('/api/predictions/import/extract').send({ text: 'A vs B' });
    expect(res.status).toBe(401);
  });
});

describe("today's fixtures and auto-publish (football-data.org + Groq)", () => {
  it('returns real fixtures from football-data.org for today and tomorrow', async () => {
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          matches: [
            {
              id: 123,
              utcDate: tomorrow,
              status: 'SCHEDULED',
              competition: { name: 'Premier League' },
              homeTeam: { name: 'Arsenal' },
              awayTeam: { name: 'Chelsea' },
            },
            {
              id: 124,
              utcDate: '2020-01-01T00:00:00Z',
              status: 'FINISHED',
              competition: { name: 'Old' },
              homeTeam: { name: 'X' },
              awayTeam: { name: 'Y' },
            },
          ],
        }),
    }) as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .get('/api/matches/today')
      .set('Authorization', `Bearer ${admin}`);

    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('football-data.org');
    expect(res.body.usedFallback).toBe(false);
    expect(res.body.fixtures).toHaveLength(1);
    expect(res.body.fixtures[0]).toMatchObject({
      externalId: '123',
      league: 'Premier League',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
    });

    const fetchMock = global.fetch as jest.Mock;
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('api.football-data.org/v4/matches?dateFrom=');
    expect(String(url)).toContain('dateTo=');
    expect(init.headers['X-Auth-Token']).toBe('test-football-key');
  });

  it('auto-generates a draft with the prediction model and publishes a fixture', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      groqResponse({
        tipType: 'ASIAN_HANDICAP',
        tip: 'Arsenal -0.5',
        confidence: 74,
        analysis: 'အိမ်ကွင်း အားသာချက်ရှိသည်။',
        predictedScore: '2 - 1',
        recommendedPick: 'အာဆင်နယ် -0.5 ရွေးပါ',
      })
    ) as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/auto-publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        items: [
          {
            league: 'Premier League',
            homeTeam: 'Arsenal',
            awayTeam: 'Chelsea',
            kickoff: '2026-12-08T20:00:00Z',
            bodyOddsRaw: '0-50',
            bodySelection: 'HOME',
            goalTotalRaw: '2+30',
            goalTotalSide: 'OVER',
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.count).toBe(1);
    expect(res.body.predictions[0].tip).toBe('Arsenal -0.5');
    expect(res.body.predictions[0].bodyGoalLine).toBe(0);
    expect(res.body.predictions[0].goalGoalLine).toBe(2);
    expect(res.body.predictions[0].predictedScore).toBe('2 - 1');
    expect(res.body.predictions[0].recommendedPick).toBe('အာဆင်နယ် -0.5 ရွေးပါ');

    const fetchMock = global.fetch as jest.Mock;
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.groq.com/openai/v1/chat/completions');
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.model).toBe('llama-3.3-70b-versatile');
    expect(body.max_tokens).toBe(4096);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('tags the top 2-3 auto-published picks as VIP and the rest FREE for a 4-match batch', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      groqResponse({
        tipType: 'HOME_WIN',
        tip: 'Home win',
        confidence: 90,
        analysis: 'အိမ်ကွင်း အားသာချက်။',
        predictedScore: '2 - 0',
        recommendedPick: 'အိမ်ကွင်းကို ရွေးပါ',
      })
    ) as unknown as typeof fetch;

    const admin = await adminToken();
    const stamp = Date.now();
    const items = Array.from({ length: 4 }, (_, index) => ({
      league: `Gating League ${stamp}`,
      homeTeam: `Home ${index} ${stamp}`,
      awayTeam: `Away ${index} ${stamp}`,
      kickoff: '2026-12-10T20:00:00Z',
      bodyOddsRaw: '0-50',
      bodySelection: 'HOME',
    }));

    const res = await request(app)
      .post('/api/predictions/import/auto-publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({ items });

    expect(res.status).toBe(201);
    expect(res.body.count).toBe(4);
    // Only top 2-3 highest-conviction are VIP, rest FREE.
    expect(res.body.predictions.filter((p: any) => !p.isFree)).toHaveLength(3);
    expect(res.body.predictions.filter((p: any) => p.isFree)).toHaveLength(1);

    const publicRes = await request(app).get('/api/predictions');
    const published = publicRes.body.predictions.filter((p: any) =>
      p.match.league === `Gating League ${stamp}`
    );
    expect(published).toHaveLength(4);
    const vip = published.find((p: any) => !p.isFree);
    expect(vip.locked).toBe(true);
    expect(vip.tip).toBeNull();
    expect(vip.analysis).toBeNull();
    expect(vip.recommendedPick).toBeNull();
    expect(vip.predictedScore).toBeNull();
  });

  it('auto-skips low-confidence risky picks and keeps them out of the public feed', async () => {
    const stamp = Date.now();
    const fetchMock = jest.fn();
    fetchMock
      .mockResolvedValueOnce(
        groqResponse({
          tipType: 'HOME_WIN',
          tip: 'Strong home win',
          confidence: 92,
          analysis: 'Strong home form.',
          predictedScore: '2 - 0',
          recommendedPick: 'Home win',
        })
      )
      .mockResolvedValueOnce(
        groqResponse({
          tipType: 'HOME_WIN',
          tip: 'Risky home win',
          confidence: 65,
          analysis: 'Unstable home form.',
          predictedScore: '1 - 1',
          recommendedPick: 'Avoid',
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const admin = await adminToken();
    const res = await request(app)
      .post('/api/predictions/import/auto-publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        items: [
          {
            league: `Risky League ${stamp}`,
            homeTeam: `Safe Home ${stamp}`,
            awayTeam: `Safe Away ${stamp}`,
            kickoff: '2026-12-11T20:00:00Z',
            bodyOddsRaw: '0-50',
            bodySelection: 'HOME',
          },
          {
            league: `Risky League ${stamp}`,
            homeTeam: `Risky Home ${stamp}`,
            awayTeam: `Risky Away ${stamp}`,
            kickoff: '2026-12-11T22:00:00Z',
            bodyOddsRaw: '0-50',
            bodySelection: 'HOME',
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.count).toBe(1);
    expect(res.body.skippedCount).toBe(1);
    expect(res.body.predictions[0]).toMatchObject({
      isSkipped: false,
      isFree: false,
      isBanker: true,
      confidence: 92,
    });
    expect(res.body.skippedPredictions[0]).toMatchObject({
      isSkipped: true,
      isBanker: false,
      confidence: 65,
    });

    expect(res.status).toBe(201);
    expect(res.body.count).toBe(1);
    expect(res.body.skippedCount).toBe(1);
    expect(res.body.predictions[0]).toMatchObject({
      isSkipped: false,
      isBanker: true,
      confidence: 92,
    });
    expect(res.body.skippedPredictions[0]).toMatchObject({
      isSkipped: true,
      confidence: 65,
    });

    const publicRes = await request(app).get('/api/predictions');
    const visible = publicRes.body.predictions.filter(
      (prediction: any) => prediction.match.league === `Risky League ${stamp}`
    );
    expect(visible).toHaveLength(1);
    expect(visible[0].match.homeTeam).toBe(`Safe Home ${stamp}`);

    const skippedRes = await request(app)
      .get('/api/predictions/skipped')
      .set('Authorization', `Bearer ${admin}`);
    expect(skippedRes.status).toBe(200);
    const skipped = skippedRes.body.predictions.filter(
      (prediction: any) => prediction.match.league === `Risky League ${stamp}`
    );
    expect(skipped).toHaveLength(1);
    expect(skipped[0].match.homeTeam).toBe(`Risky Home ${stamp}`);
  });

  it('settles predictions from an uploaded past-results screenshot', async () => {
    const stamp = Date.now();
    const homeTeam = `Settle Home ${stamp}`;
    const awayTeam = `Settle Away ${stamp}`;
    const admin = await adminToken();

    const prediction = await createPrediction(admin, {
      league: `Settle League ${stamp}`,
      homeTeam,
      awayTeam,
      kickoff: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      tipType: 'HOME_WIN',
      tip: 'Home win',
      confidence: 80,
    });

    global.fetch = jest.fn().mockResolvedValue(
      groqResponse({
        results: [
          {
            league: `Settle League ${stamp}`,
            homeTeam,
            awayTeam,
            homeScore: 3,
            awayScore: 1,
            finalScore: '3 - 1',
          },
        ],
      })
    ) as unknown as typeof fetch;

    const res = await request(app)
      .post('/api/predictions/import/results')
      .set('Authorization', `Bearer ${admin}`)
      .attach('images', Buffer.from('fake-result-bytes'), {
        filename: 'results.png',
        contentType: 'image/png',
      });

    expect(res.status).toBe(200);
    expect(res.body.extracted).toBe(1);
    expect(res.body.matched).toBe(1);
    expect(res.body.settled).toBe(1);
    expect(res.body.matches[0].finalScore).toBe('3 - 1');

    const historyRes = await request(app).get('/api/predictions/history');
    const settled = historyRes.body.predictions.find(
      (item: any) => item.id === prediction.id
    );
    expect(settled).toBeDefined();
    expect(settled.resultStatus).toBe('WIN');
    expect(settled.profitUnits).toBeGreaterThan(0);
  });

  it('rejects fixtures without odds or with invalid odds', async () => {
    const admin = await adminToken();
    const missing = await request(app)
      .post('/api/predictions/import/auto-publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        items: [{ league: 'L', homeTeam: 'A', awayTeam: 'B', kickoff: '2026-12-08T20:00:00Z' }],
      });
    expect(missing.status).toBe(400);

    const invalid = await request(app)
      .post('/api/predictions/import/auto-publish')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        items: [
          {
            league: 'L',
            homeTeam: 'A',
            awayTeam: 'B',
            kickoff: '2026-12-08T20:00:00Z',
            bodyOddsRaw: '1.5',
          },
        ],
      });
    expect(invalid.status).toBe(400);
  });

  it('forbids unauthenticated fixture requests', async () => {
    const res = await request(app).get('/api/matches/today');
    expect(res.status).toBe(401);
  });
});
