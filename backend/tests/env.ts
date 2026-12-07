process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'file:./test.db';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_EXPIRES_IN = '1h';
process.env.UPLOAD_DIR = 'uploads/test-receipts';
process.env.ADMIN_EMAIL = 'admin@footballtips.local';
process.env.ADMIN_PASSWORD = 'Admin@12345';
process.env.AI_PROVIDER = 'mock';
