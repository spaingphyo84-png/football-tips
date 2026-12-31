import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../backend/src/app';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await (app as unknown as (req: IncomingMessage, res: ServerResponse) => Promise<void>)(req, res);
}
