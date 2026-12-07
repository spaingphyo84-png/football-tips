import { ADMIN_EMAIL, ADMIN_PASSWORD, app, login, registerUser, request, uniqueEmail } from './helpers';

describe('Auth & seeded admin', () => {
  it('health check responds ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('registers a new Free user and returns a token', async () => {
    const email = uniqueEmail('reg');
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email, password: 'Password123' });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe(email);
    expect(res.body.user.role).toBe('FREE');
    expect(res.body.user.vipActive).toBe(false);
  });

  it('rejects duplicate registration with 409', async () => {
    const email = uniqueEmail('dupe');
    await request(app).post('/api/auth/register').send({ email, password: 'Password123' });
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email, password: 'Password123' });
    expect(res.status).toBe(409);
  });

  it('rejects short passwords with 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: uniqueEmail('short'), password: 'short' });
    expect(res.status).toBe(400);
  });

  it('logs in with valid credentials and rejects bad passwords', async () => {
    const { email, password } = await registerUser();

    const ok = await request(app).post('/api/auth/login').send({ email, password });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();

    const bad = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'WrongPassword1' });
    expect(bad.status).toBe(401);
  });

  it('blocks /me without a token and allows it with one', async () => {
    const unauth = await request(app).get('/api/auth/me');
    expect(unauth.status).toBe(401);

    const { token, email } = await registerUser();
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
  });

  it('has a seeded admin account that can log in', async () => {
    const token = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    expect(token).toBeTruthy();

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('ADMIN');
  });

  it('forbids non-admins from admin-only routes', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });
});
