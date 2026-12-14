import { resolveEmailConfig } from './email-config';

describe('resolveEmailConfig', () => {
  const valid = {
    host: 'smtp.example.test',
    port: '587',
    secure: 'false',
    from: 'alerts@example.test',
  };

  it('accepts a complete configuration and applies port/secure defaults', () => {
    const status = resolveEmailConfig(valid);
    expect(status.configured).toBe(true);
    expect(status.reasons).toEqual([]);
    expect(status.port).toBe(587);
    expect(status.secure).toBe(false);
  });

  it('treats missing and empty values as unconfigured without throwing', () => {
    const status = resolveEmailConfig({
      host: '   ',
      port: '',
      secure: '',
      from: '',
    });
    expect(status.configured).toBe(false);
    expect(status.reasons).toEqual(
      expect.arrayContaining(['SMTP_HOST is missing', 'SMTP_FROM is missing']),
    );
  });

  it('rejects a malformed from address', () => {
    const status = resolveEmailConfig({ ...valid, from: 'not-an-email' });
    expect(status.configured).toBe(false);
    expect(status.reasons).toContain('SMTP_FROM is not a valid email address');
  });

  it.each(['abc', '0', '70000', '-1', '587.5'])(
    'rejects an invalid port %s',
    (port) => {
      const status = resolveEmailConfig({ ...valid, port });
      expect(status.configured).toBe(false);
      expect(status.reasons).toContain(
        'SMTP_PORT must be an integer between 1 and 65535',
      );
    },
  );

  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
    [true, true],
    [false, false],
  ])('parses SMTP_SECURE=%s', (secure, expected) => {
    const status = resolveEmailConfig({ ...valid, secure });
    expect(status.configured).toBe(true);
    expect(status.secure).toBe(expected);
  });

  it('rejects an unparseable secure flag', () => {
    const status = resolveEmailConfig({ ...valid, secure: 'yes-please' });
    expect(status.configured).toBe(false);
    expect(status.reasons).toContain('SMTP_SECURE must be true or false');
  });

  it('rejects half of an smtp credential pair', () => {
    const withUser = resolveEmailConfig({ ...valid, user: 'mailer' });
    expect(withUser.configured).toBe(false);
    expect(withUser.reasons).toContain(
      'SMTP_USER and SMTP_PASSWORD must be set together',
    );

    const withPassword = resolveEmailConfig({
      ...valid,
      password: 'secret-value',
    });
    expect(withPassword.configured).toBe(false);
    expect(withPassword.reasons).toContain(
      'SMTP_USER and SMTP_PASSWORD must be set together',
    );
  });

  it('accepts a complete credential pair', () => {
    const status = resolveEmailConfig({
      ...valid,
      user: 'mailer',
      password: 'secret-value',
    });
    expect(status.configured).toBe(true);
    expect(status.user).toBe('mailer');
  });

  it('never includes a secret value in the reported reasons', () => {
    const status = resolveEmailConfig({
      ...valid,
      user: 'mailer',
      password: 'super-secret-password',
      secure: 'maybe',
    });
    const reasons = status.reasons.join(' ');
    expect(reasons).not.toContain('super-secret-password');
    expect(reasons).not.toContain('smtp.example.test');
  });
});
