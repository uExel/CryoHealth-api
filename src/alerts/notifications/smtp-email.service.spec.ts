import { ConfigService } from '@nestjs/config';
import { SmtpEmailService } from './smtp-email.service';

function makeService(values: Record<string, unknown>): SmtpEmailService {
  const config = {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
  return new SmtpEmailService(config);
}

const configuredValues = {
  'email.host': 'smtp.example.test',
  'email.port': '587',
  'email.secure': 'false',
  'email.from': 'alerts@example.test',
};

describe('SmtpEmailService', () => {
  it('constructs safely and reports disabled when SMTP is absent', () => {
    const service = makeService({});
    expect(service.isConfigured()).toBe(false);
    expect(service.getStatus()).toEqual({
      configured: false,
      reasons: expect.arrayContaining([
        'SMTP_HOST is missing',
        'SMTP_FROM is missing',
      ]),
    });
  });

  it('constructs safely and reports disabled for invalid optional settings', () => {
    const service = makeService({
      ...configuredValues,
      'email.port': 'not-a-port',
      'email.secure': 'sometimes',
      'email.user': 'only-user',
    });
    expect(service.isConfigured()).toBe(false);
    expect(service.getStatus().reasons).toEqual(
      expect.arrayContaining([
        'SMTP_PORT must be an integer between 1 and 65535',
        'SMTP_SECURE must be true or false',
        'SMTP_USER and SMTP_PASSWORD must be set together',
      ]),
    );
  });

  it('is configured with a complete setting set', () => {
    const service = makeService(configuredValues);
    expect(service.isConfigured()).toBe(true);
    expect(service.getStatus()).toEqual({ configured: true, reasons: [] });
  });

  it('throws a descriptive error instead of silently pretending to send', async () => {
    const service = makeService({});
    await expect(
      service.send({ to: 'chw@example.test', subject: 's', text: 't' }),
    ).rejects.toThrow(/SMTP is not configured/);
  });
});
