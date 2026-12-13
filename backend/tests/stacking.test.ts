import {
  adminToken,
  app,
  registerUser,
  request,
} from './helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

async function submitPayment(
  token: string,
  planId: string,
  amountMMK: number,
  receipt = Buffer.from(`fake-receipt-image-${Date.now()}-${Math.random()}`)
) {
  return request(app)
    .post('/api/payments')
    .set('Authorization', `Bearer ${token}`)
    .field('planId', planId)
    .field('method', 'KBZPAY')
    .field('transactionRef', `TX-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    .field('amountMMK', String(amountMMK))
    .attach('receipt', receipt, {
      filename: 'receipt.png',
      contentType: 'image/png',
    });
}

describe('Manual payment approval & stacking renewals', () => {
  let admin: string;
  let weeklyPlan: any;

  beforeAll(async () => {
    admin = await adminToken();
    const plansRes = await request(app).get('/api/plans');
    expect(plansRes.status).toBe(200);
    weeklyPlan = plansRes.body.plans.find((p: any) => p.durationDays === 7);
    expect(weeklyPlan).toBeTruthy();
  });

  it('accepts a payment with a receipt and stores a transaction reference', async () => {
    const { token } = await registerUser();
    const res = await submitPayment(token, weeklyPlan.id, weeklyPlan.priceMMK);

    expect(res.status).toBe(201);
    expect(res.body.payment.status).toBe('PENDING');
    expect(res.body.payment.transactionRef).toContain('TX-');
    expect(res.body.payment.receiptPath).toBeTruthy();
  });

  it('rejects a receipt image that has already been submitted', async () => {
    const firstUser = await registerUser();
    const secondUser = await registerUser();
    const receipt = Buffer.from(`duplicate-receipt-${Date.now()}`);

    const first = await submitPayment(
      firstUser.token,
      weeklyPlan.id,
      weeklyPlan.priceMMK,
      receipt
    );
    expect(first.status).toBe(201);
    expect(first.body.payment.receiptHash).toMatch(/^[a-f0-9]{64}$/);

    const duplicate = await submitPayment(
      secondUser.token,
      weeklyPlan.id,
      weeklyPlan.priceMMK,
      receipt
    );
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toContain('already been submitted');
  });

  it('rejects invalid payment methods', async () => {
    const { token } = await registerUser();
    const res = await request(app)
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .field('planId', weeklyPlan.id)
      .field('method', 'PAYPAL')
      .field('transactionRef', 'TX-BAD')
      .field('amountMMK', '1000');
    expect(res.status).toBe(400);
  });

  it('stacks successive approved renewals from the current expiry', async () => {
    const { token, user } = await registerUser();

    const first = await submitPayment(token, weeklyPlan.id, weeklyPlan.priceMMK);
    expect(first.status).toBe(201);

    const before = Date.now();
    const approve1 = await request(app)
      .post(`/api/payments/${first.body.payment.id}/approve`)
      .set('Authorization', `Bearer ${admin}`);
    expect(approve1.status).toBe(200);
    expect(approve1.body.user.role).toBe('VIP');

    const firstExpiry = new Date(approve1.body.user.vipExpiresAt).getTime();
    expect(firstExpiry).toBeGreaterThanOrEqual(before + 7 * DAY_MS - 5000);
    expect(firstExpiry).toBeLessThanOrEqual(Date.now() + 7 * DAY_MS + 5000);

    const second = await submitPayment(token, weeklyPlan.id, weeklyPlan.priceMMK);
    expect(second.status).toBe(201);

    const approve2 = await request(app)
      .post(`/api/payments/${second.body.payment.id}/approve`)
      .set('Authorization', `Bearer ${admin}`);
    expect(approve2.status).toBe(200);

    const secondExpiry = new Date(approve2.body.user.vipExpiresAt).getTime();
    // Stacked: extends the existing expiry by exactly one week.
    expect(Math.abs(secondExpiry - (firstExpiry + 7 * DAY_MS))).toBeLessThan(1000);
    // Not reset from "now".
    expect(secondExpiry).toBeGreaterThan(Date.now() + 13 * DAY_MS);

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.body.user.role).toBe('VIP');
    expect(new Date(me.body.user.vipExpiresAt).getTime()).toBe(secondExpiry);
  });

  it('keeps the ADMIN role while extending VIP expiry for admin payments', async () => {
    const before = Date.now();
    const payment = await submitPayment(admin, weeklyPlan.id, weeklyPlan.priceMMK);
    expect(payment.status).toBe(201);

    const approve = await request(app)
      .post(`/api/payments/${payment.body.payment.id}/approve`)
      .set('Authorization', `Bearer ${admin}`);
    expect(approve.status).toBe(200);
    expect(approve.body.user.role).toBe('ADMIN');

    const expiry = new Date(approve.body.user.vipExpiresAt).getTime();
    expect(expiry).toBeGreaterThanOrEqual(before + 7 * DAY_MS - 5000);
    expect(expiry).toBeLessThanOrEqual(Date.now() + 7 * DAY_MS + 5000);

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${admin}`);
    expect(me.body.user.role).toBe('ADMIN');
    expect(new Date(me.body.user.vipExpiresAt).getTime()).toBe(expiry);
  });

  it('does not activate VIP or change expiry when a payment is rejected', async () => {
    const { token } = await registerUser();

    const payment = await submitPayment(token, weeklyPlan.id, weeklyPlan.priceMMK);
    expect(payment.status).toBe(201);

    const reject = await request(app)
      .post(`/api/payments/${payment.body.payment.id}/reject`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ reason: 'Receipt unreadable' });
    expect(reject.status).toBe(200);
    expect(reject.body.payment.status).toBe('REJECTED');
    expect(reject.body.payment.rejectionReason).toBe('Receipt unreadable');

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.body.user.role).toBe('FREE');
    expect(me.body.user.vipExpiresAt).toBeNull();
  });
});
