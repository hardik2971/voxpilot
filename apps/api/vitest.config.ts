import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    pool: 'forks',
    // PGlite loads its WASM + pgvector bundles relative to its own files; keep it out of the transform pipeline.
    server: { deps: { external: [/@electric-sql\/pglite/] } },
    // Tests are hermetic: real provider keys from the developer's .env must never be used (dotenv does not
    // override variables that are already set, so blanking them here wins).
    env: {
      NODE_ENV: 'test', SIMULATOR_SPEED: '500', DATABASE_URL: '', LOG_LEVEL: 'silent', SANDBOX_PAYMENTS: 'true', CALL_SIMULATOR: 'true',
      ...Object.fromEntries(
        [
          'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_DEFAULT_FROM_NUMBER', 'PLIVO_AUTH_ID', 'PLIVO_AUTH_TOKEN',
          'ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'OPENAI_PROJECT_ID', 'OPENAI_SIP_WEBHOOK_SECRET',
          'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'WHATSAPP_VERIFY_TOKEN', 'META_APP_SECRET',
          'STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID',
          'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 
          'MAIL_HOST', 'MAIL_USERNAME', 'MAIL_PASSWORD', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'OBJECT_STORAGE_ENDPOINT', 'OBJECT_STORAGE_BUCKET', 'OBJECT_STORAGE_ACCESS_KEY', 'OBJECT_STORAGE_SECRET_KEY', 'PUBLIC_WEBHOOK_BASE_URL',
        ].map((k) => [k, '']),
      ),
    },
  },
});
