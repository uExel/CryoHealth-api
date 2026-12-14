import * as Joi from 'joi';

/** Fail fast at boot on a missing or malformed env var, instead of three files
 *  (app wiring, the CLI datasource, .env.example) drifting their own defaults —
 *  DB_PORT's default had already drifted once during scaffolding before this existed. */
export const validationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  CORS_ORIGINS: Joi.string().default(
    'http://localhost:8080,https://cryohealth.io',
  ),
  JWT_SECRET: Joi.string().min(16).required(),
  JWT_EXPIRES: Joi.string().default('12h'),
  GEO_SERVICE_API_KEY: Joi.string().min(32).required(),
  FIREBASE_PROJECT_ID: Joi.string().min(1).when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
  FIREBASE_CLIENT_EMAIL: Joi.string().min(1).when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
  FIREBASE_PRIVATE_KEY: Joi.string().min(1).when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
  // Alert email is optional. Production must boot without SMTP; set
  // SMTP_REQUIRED=true only where a missing relay should fail the deployment.
  // When false, all SMTP_* keys stay loosely typed so a typo cannot crash the
  // API — resolveEmailConfig() reports it and the worker disables email.
  SMTP_REQUIRED: Joi.boolean()
    .truthy('true', '1')
    .falsy('false', '0')
    .empty('')
    .default(false),
  SMTP_HOST: Joi.when('SMTP_REQUIRED', {
    is: true,
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().empty('').optional(),
  }),
  SMTP_PORT: Joi.when('SMTP_REQUIRED', {
    is: true,
    then: Joi.number().integer().min(1).max(65535).empty('').default(587),
    otherwise: Joi.string().empty('').optional(),
  }),
  SMTP_SECURE: Joi.when('SMTP_REQUIRED', {
    is: true,
    then: Joi.boolean().empty('').default(false),
    otherwise: Joi.string().empty('').optional(),
  }),
  SMTP_USER: Joi.string().empty(''),
  SMTP_PASSWORD: Joi.string().empty(''),
  SMTP_FROM: Joi.when('SMTP_REQUIRED', {
    is: true,
    then: Joi.string().empty('').email().required(),
    otherwise: Joi.string().empty('').optional(),
  }),
  EMAIL_BATCH_SIZE: Joi.number().integer().min(1).max(500).default(50),
  EMAIL_MAX_ATTEMPTS: Joi.number().integer().min(1).default(8),
  EMAIL_RETRY_BASE_MS: Joi.number().integer().min(1000).default(30000),
  EMAIL_RETRY_MAX_MS: Joi.number().integer().min(1000).default(21600000),
  EMAIL_POLL_INTERVAL_MS: Joi.number().integer().min(1000).default(10000),
  // Stale alert emails are failed (never deleted) so a later SMTP repair cannot
  // deliver days-old hazard warnings. This only touches email delivery rows.
  EMAIL_MAX_PENDING_AGE_HOURS: Joi.number().integer().min(1).default(24),
  PUSH_BATCH_SIZE: Joi.number().integer().min(1).max(500).default(500),
  PUSH_MAX_ATTEMPTS: Joi.number().integer().min(1).default(8),
  PUSH_RETRY_BASE_MS: Joi.number().integer().min(1000).default(30000),
  PUSH_RETRY_MAX_MS: Joi.number().integer().min(1000).default(21600000),
  PUSH_POLL_INTERVAL_MS: Joi.number().integer().min(1000).default(10000),
  PUSH_STALE_DEVICE_DAYS: Joi.number().integer().min(1).default(60),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5433),
  DB_USER: Joi.string().default('cryohealth'),
  DB_PASSWORD: Joi.string().default('cryohealth-dev'),
  DB_NAME: Joi.string().default('cryohealth'),
})
  .custom((value, helpers) => {
    // Strict mode only: in optional mode an incomplete credential pair is a
    // reason to disable email, not a reason to refuse to start. The runtime
    // resolver (email-config.ts) handles the optional case.
    if (!value.SMTP_REQUIRED) return value;
    const hasUser =
      typeof value.SMTP_USER === 'string' && value.SMTP_USER.length > 0;
    const hasPassword =
      typeof value.SMTP_PASSWORD === 'string' && value.SMTP_PASSWORD.length > 0;
    if (hasUser !== hasPassword) {
      return helpers.error('smtp.credentials');
    }
    return value;
  })
  .messages({
    'smtp.credentials':
      '"SMTP_USER" and "SMTP_PASSWORD" must be provided together',
  });
