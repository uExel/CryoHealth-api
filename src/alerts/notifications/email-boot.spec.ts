import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import configuration from '../../config/configuration';
import { validationSchema } from '../../config/validation.schema';
import { AlertEmailWorker } from './alert-email.worker';
import { SmtpEmailService } from './smtp-email.service';

/** Boots the real configuration + email wiring (no database) to prove that an
 *  optional alert-email channel can never stop the API from starting. This is
 *  the regression test for the 2026-12-04 outage, where a missing SMTP_HOST in
 *  production made Nest refuse to boot. */
describe('email channel boot', () => {
  const requiredEnv = {
    NODE_ENV: 'production',
    JWT_SECRET: 'a'.repeat(32),
    GEO_SERVICE_API_KEY: 'b'.repeat(32),
    FIREBASE_PROJECT_ID: 'demo-project',
    FIREBASE_CLIENT_EMAIL: 'demo@example.com',
    FIREBASE_PRIVATE_KEY: 'demo-private-key',
  };
  const touched = [
    ...Object.keys(requiredEnv),
    'SMTP_REQUIRED',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'SMTP_FROM',
  ];

  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(touched.map((key) => [key, process.env[key]]));
  });

  afterEach(() => {
    for (const key of touched) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  async function boot(env: Record<string, string>) {
    for (const key of touched) delete process.env[key];
    Object.assign(process.env, requiredEnv, env);

    const dataSource = { query: jest.fn().mockResolvedValue([]) };
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [configuration],
          validationSchema,
          validationOptions: { abortEarly: false, allowUnknown: true },
        }),
      ],
      providers: [
        SmtpEmailService,
        AlertEmailWorker,
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    const email = app.get(SmtpEmailService);
    const worker = app.get(AlertEmailWorker);
    return { app, email, worker, dataSource };
  }

  it('starts in production with SMTP entirely absent, email disabled', async () => {
    const { app, email, dataSource } = await boot({});
    expect(email.isConfigured()).toBe(false);
    expect(email.getStatus().reasons).toEqual(
      expect.arrayContaining(['SMTP_HOST is missing', 'SMTP_FROM is missing']),
    );
    // A disabled channel must not touch the queue.
    expect(dataSource.query).not.toHaveBeenCalled();
    await app.close();
  });

  it('starts in production with empty SMTP values', async () => {
    const { app, email } = await boot({
      SMTP_REQUIRED: 'false',
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_SECURE: '',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      SMTP_FROM: '',
    });
    expect(email.isConfigured()).toBe(false);
    await app.close();
  });

  it('starts in production with malformed SMTP values instead of crashing', async () => {
    const { app, email } = await boot({
      SMTP_REQUIRED: 'false',
      SMTP_HOST: '',
      SMTP_PORT: 'not-a-port',
      SMTP_SECURE: 'sometimes',
      SMTP_USER: 'user-without-password',
      SMTP_FROM: 'not-an-email',
    });
    expect(email.isConfigured()).toBe(false);
    expect(email.getStatus().reasons).toEqual(
      expect.arrayContaining([
        'SMTP_PORT must be an integer between 1 and 65535',
        'SMTP_SECURE must be true or false',
        'SMTP_USER and SMTP_PASSWORD must be set together',
      ]),
    );
    await app.close();
  });

  it('starts and enables the channel with a complete SMTP configuration', async () => {
    const { app, email } = await boot({
      SMTP_REQUIRED: 'true',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'secret-value',
      SMTP_FROM: 'alerts@example.com',
    });
    expect(email.isConfigured()).toBe(true);
    expect(email.getStatus()).toEqual({ configured: true, reasons: [] });
    await app.close();
  });

  it('refuses to boot only when SMTP_REQUIRED=true and SMTP is missing', async () => {
    await expect(boot({ SMTP_REQUIRED: 'true' })).rejects.toThrow(/SMTP_HOST/);
  });
});
