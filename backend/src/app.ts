import cors from 'cors';
import express from 'express';
import { errorHandler, notFound } from './middleware/error';
import { authRouter } from './modules/auth/auth.routes';
import { matchesRouter } from './modules/matches/matches.routes';
import { paymentsRouter } from './modules/payments/payments.routes';
import { plansRouter } from './modules/plans/plans.routes';
import { predictionsRouter } from './modules/predictions/predictions.routes';
import { usersRouter } from './modules/users/users.routes';
import { settingsRouter } from './modules/settings/settings.routes';
import { adminRouter } from './modules/admin/admin.routes';
import {
  ensurePredictionInternationalColumns,
  runPre2027LegacyCleanupOnce,
} from './services/schemaEnsure';

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use(
    ['/api/predictions', '/api/matches', '/api/admin'],
    (_req, _res, next) => {
      ensurePredictionInternationalColumns().then(
        () => {
          next();
          void runPre2027LegacyCleanupOnce();
        },
        () => next()
      );
    }
  );

  app.use('/api/auth', authRouter);
  app.use('/api/plans', plansRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/predictions', predictionsRouter);
  app.use('/api/matches', matchesRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/admin', adminRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
