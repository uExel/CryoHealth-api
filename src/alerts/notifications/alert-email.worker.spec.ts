import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AlertEmailWorker } from './alert-email.worker';
import { SmtpEmailService } from './smtp-email.service';

const delivery = {
  id: 'delivery-1',
  email: 'chw@example.test',
  subject: '[HIGH] Lake warning',
  body: 'Move to high ground.',
  attempt_count: 1,
};

function makeWorker(
  dataSource: { query: jest.Mock },
  email: Record<string, jest.Mock>,
  settings: Record<string, number> = {},
): AlertEmailWorker {
  const config = {
    get: (key: string) => settings[key],
  };
  return new AlertEmailWorker(
    dataSource as unknown as DataSource,
    email as unknown as SmtpEmailService,
    config as unknown as ConfigService,
  );
}

describe('AlertEmailWorker', () => {
  it('sends pending alert email and marks delivery sent', async () => {
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValueOnce(undefined) // recover stale claims
        .mockResolvedValueOnce([]) // expire old pending
        .mockResolvedValueOnce([[delivery], 1]) // claim
        .mockResolvedValueOnce(undefined), // mark sent
    };
    const email = {
      isConfigured: jest.fn().mockReturnValue(true),
      send: jest.fn().mockResolvedValue(undefined),
    };
    const worker = makeWorker(dataSource, email, {
      'email.maxPendingAgeHours': 24,
    });

    await worker.processPending();

    expect(email.send).toHaveBeenCalledWith({
      to: 'chw@example.test',
      subject: '[HIGH] Lake warning',
      text: 'Move to high ground.',
    });
    expect(dataSource.query).toHaveBeenLastCalledWith(
      expect.stringContaining(`"status" = 'sent'`),
      ['delivery-1'],
    );
  });

  it('does not process a queue without SMTP configuration', async () => {
    const dataSource = { query: jest.fn() };
    const email = { isConfigured: jest.fn().mockReturnValue(false) };
    const worker = makeWorker(dataSource, email);

    await worker.processPending();
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('logs why email is disabled at boot and does not start a timer', () => {
    const dataSource = { query: jest.fn() };
    const email = {
      isConfigured: jest.fn().mockReturnValue(false),
      getStatus: jest.fn().mockReturnValue({
        configured: false,
        reasons: ['SMTP_HOST is missing'],
      }),
    };
    const worker = makeWorker(dataSource, email);
    const warn = jest
      .spyOn(
        (worker as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    const interval = jest.spyOn(global, 'setInterval');

    worker.onModuleInit();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('EMAIL DELIVERY DISABLED'),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SMTP_HOST'));
    expect(interval).not.toHaveBeenCalled();
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('expires only stale email delivery rows using the configured age', async () => {
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValueOnce(undefined) // recover
        .mockResolvedValueOnce([]) // expire
        .mockResolvedValueOnce([[], 0]), // claim
    };
    const email = {
      isConfigured: jest.fn().mockReturnValue(true),
      send: jest.fn(),
    };
    const worker = makeWorker(dataSource, email, {
      'email.maxPendingAgeHours': 12,
    });

    await worker.processPending();

    const expireCall = dataSource.query.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes(`"status" = 'failed'`) &&
        call[0].includes('INTERVAL'),
    );
    expect(expireCall).toBeDefined();
    expect(expireCall?.[0]).toContain('alert_email_deliveries');
    expect(expireCall?.[0]).not.toMatch(/\bUPDATE\s+"alerts"/i);
    expect(expireCall?.[1]).toEqual([12]);

    const claimCall = dataSource.query.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' && call[0].includes('WITH candidates'),
    );
    expect(claimCall?.[1]).toEqual([8, 50, 12]);
  });

  it('records a send failure without throwing and without marking sent', async () => {
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValueOnce(undefined) // recover
        .mockResolvedValueOnce([]) // expire
        .mockResolvedValueOnce([[delivery], 1]) // claim
        .mockResolvedValueOnce(undefined), // mark failed/retry
    };
    const email = {
      isConfigured: jest.fn().mockReturnValue(true),
      send: jest.fn().mockRejectedValue(new Error('relay refused')),
    };
    const worker = makeWorker(dataSource, email);
    const error = jest
      .spyOn(
        (worker as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);

    await expect(worker.processPending()).resolves.toBeUndefined();

    const failureUpdate = dataSource.query.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' && call[0].includes('"last_error" = $3'),
    );
    expect(failureUpdate).toBeDefined();
    expect(failureUpdate?.[0]).not.toContain(`"status" = 'sent'`);
    expect(failureUpdate?.[1]).toEqual([
      'delivery-1',
      8,
      'relay refused',
      expect.any(Date),
    ]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('Email delivery delivery-1 failed'),
    );
  });
});
