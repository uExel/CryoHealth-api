import { validationSchema } from './validation.schema';

const base = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a'.repeat(32),
  GEO_SERVICE_API_KEY: 'b'.repeat(32),
  FIREBASE_PROJECT_ID: 'demo-project',
  FIREBASE_CLIENT_EMAIL: 'demo@example.test',
  FIREBASE_PRIVATE_KEY: 'demo-private-key',
};

const validSmtp = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_FROM: 'alerts@example.com',
};

function validate(env: Record<string, string>) {
  return validationSchema.validate(
    { ...base, ...env },
    { abortEarly: false, allowUnknown: true },
  );
}

describe('validationSchema — optional SMTP', () => {
  it('accepts production with no SMTP configuration when SMTP_REQUIRED is unset', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    expect(result.value.SMTP_REQUIRED).toBe(false);
  });

  it('accepts production with SMTP_REQUIRED=false and no SMTP configuration', () => {
    expect(validate({ SMTP_REQUIRED: 'false' }).error).toBeUndefined();
  });

  it('accepts empty SMTP values in optional mode', () => {
    const result = validate({
      SMTP_REQUIRED: 'false',
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_SECURE: '',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      SMTP_FROM: '',
    });
    expect(result.error).toBeUndefined();
  });

  it('accepts malformed SMTP values in optional mode (runtime disables email)', () => {
    const result = validate({
      SMTP_REQUIRED: 'false',
      SMTP_HOST: '',
      SMTP_PORT: 'not-a-number',
      SMTP_SECURE: 'sometimes',
      SMTP_FROM: 'not-an-email',
      SMTP_USER: 'only-user',
    });
    expect(result.error).toBeUndefined();
  });

  it('requires host and from when SMTP_REQUIRED=true', () => {
    const result = validate({ SMTP_REQUIRED: 'true' });
    expect(result.error).toBeDefined();
    expect(result.error?.message).toContain('SMTP_HOST');
    expect(result.error?.message).toContain('SMTP_FROM');
  });

  it('accepts a complete configuration when SMTP_REQUIRED=true', () => {
    const result = validate({ SMTP_REQUIRED: 'true', ...validSmtp });
    expect(result.error).toBeUndefined();
  });

  it('accepts SMTP_REQUIRED=1 as true', () => {
    const result = validate({ SMTP_REQUIRED: '1', ...validSmtp });
    expect(result.error).toBeUndefined();
    expect(result.value.SMTP_REQUIRED).toBe(true);
  });

  it('rejects an invalid port when SMTP_REQUIRED=true', () => {
    const result = validate({
      SMTP_REQUIRED: 'true',
      ...validSmtp,
      SMTP_PORT: 'abc',
    });
    expect(result.error?.message).toContain('SMTP_PORT');
  });

  it('rejects an invalid secure flag when SMTP_REQUIRED=true', () => {
    const result = validate({
      SMTP_REQUIRED: 'true',
      ...validSmtp,
      SMTP_SECURE: 'maybe',
    });
    expect(result.error?.message).toContain('SMTP_SECURE');
  });

  it('rejects a malformed from address when SMTP_REQUIRED=true', () => {
    const result = validate({
      SMTP_REQUIRED: 'true',
      ...validSmtp,
      SMTP_FROM: 'nope',
    });
    expect(result.error?.message).toContain('SMTP_FROM');
  });

  it('rejects a half-configured credential pair when SMTP_REQUIRED=true', () => {
    const result = validate({
      SMTP_REQUIRED: 'true',
      ...validSmtp,
      SMTP_USER: 'mailer',
    });
    expect(result.error?.message).toContain('SMTP_USER');
    expect(result.error?.message).toContain('SMTP_PASSWORD');
  });

  it('allows a half-configured credential pair in optional mode', () => {
    const result = validate({
      SMTP_REQUIRED: 'false',
      ...validSmtp,
      SMTP_USER: 'mailer',
    });
    expect(result.error).toBeUndefined();
  });
});
