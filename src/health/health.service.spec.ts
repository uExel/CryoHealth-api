import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { HealthService } from './health.service';

function makeService(
  dbUp: boolean,
  emailValues: Record<string, unknown> = {},
): HealthService {
  const db = {
    query: dbUp
      ? jest.fn().mockResolvedValue([{ '?column?': 1 }])
      : jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
  };
  const config = {
    get: (key: string) => emailValues[key],
  };
  return new HealthService(
    db as unknown as DataSource,
    config as unknown as ConfigService,
  );
}

describe('HealthService.checkPublic', () => {
  it('stays ok and reports email disabled when SMTP is absent', async () => {
    const health = await makeService(true).checkPublic();
    expect(health.status).toBe('ok');
    expect(health.database).toBe('up');
    expect(health.email.status).toBe('disabled');
    expect(health.email.reasons).toEqual(
      expect.arrayContaining(['SMTP_HOST is missing', 'SMTP_FROM is missing']),
    );
  });

  it('reports configured (not reachable) when SMTP settings are complete', async () => {
    const health = await makeService(true, {
      'email.host': 'smtp.example.test',
      'email.port': '587',
      'email.secure': 'false',
      'email.from': 'alerts@example.test',
    }).checkPublic();
    expect(health).toEqual({
      status: 'ok',
      database: 'up',
      email: { status: 'configured', reasons: [] },
    });
  });

  it('keeps degraded driven by the database, not by email configuration', async () => {
    const health = await makeService(false).checkPublic();
    expect(health.status).toBe('degraded');
    expect(health.database).toBe('down');
    expect(health.email.status).toBe('disabled');

    const configuredButDbDown = await makeService(false, {
      'email.host': 'smtp.example.test',
      'email.from': 'alerts@example.test',
    }).checkPublic();
    expect(configuredButDbDown.status).toBe('degraded');
    expect(configuredButDbDown.email.status).toBe('configured');
  });
});
