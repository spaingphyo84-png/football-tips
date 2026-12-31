import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { env } from '../config/env';
import { ApiError } from './error';

const uploadRoot = path.isAbsolute(env.uploadDir)
  ? env.uploadDir
  : path.resolve(process.cwd(), env.uploadDir);
try {
  fs.mkdirSync(uploadRoot, { recursive: true });
} catch {
  console.warn(`[upload] could not create upload directory: ${uploadRoot}`);
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadRoot),
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    cb(null, `${unique}${path.extname(file.originalname)}`);
  },
});

export const uploadReceipt = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
      return;
    }
    const error: ApiError = new Error('Only image receipt uploads are allowed');
    error.status = 400;
    cb(error);
  },
});

/**
 * In-memory import upload used for screenshot parsing. The image is never
 * persisted; it is read into a base64 payload for the AI vision adapter.
 */
export const uploadImportImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
      return;
    }
    const error: ApiError = new Error('Only image uploads are allowed');
    error.status = 400;
    cb(error);
  },
});

export { uploadRoot };
