import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Alert } from './entities/alert.entity';
import { User } from '../users/entities/user.entity';
import { AlertsService } from './alerts.service';
import { NOTIFICATION_CHANNELS } from './notifications/notification-channel';
import { PushQueueService } from '../push/push-queue.service';
import { AlertEmailQueueService } from './notifications/alert-email-queue.service';

describe('AlertsService', () => {
  const alertsRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    findAndCount: jest.fn(),
  };
  const usersRepo = { find: jest.fn() };
  const channel = {
    kind: 'test',
    send: jest.fn().mockResolvedValue(undefined),
  };
  const pushQueue = { enqueueAlert: jest.fn().mockResolvedValue(undefined) };
  const emailQueue = { enqueueAlert: jest.fn().mockResolvedValue(undefined) };

  // Mocks a transaction() call by handing the callback an EntityManager stand-in whose
  // getRepository() returns per-entity mocks the test configures via `managerRepos`.
  type MockRepo = Record<string, jest.Mock>;
  let managerRepos: Record<string, MockRepo>;
  const managerQuery = jest.fn();
  const dataSource = {
    transaction: jest.fn(
      (
        cb: (m: {
          getRepository: (e: { name: string }) => MockRepo;
          query: jest.Mock;
        }) => unknown,
      ) =>
        cb({
          getRepository: (entity) => managerRepos[entity.name],
          query: managerQuery,
        }),
    ),
  };

  let service: AlertsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    managerRepos = {};
    const mod = await Test.createTestingModule({
      providers: [
        AlertsService,
        { provide: getRepositoryToken(Alert), useValue: alertsRepo },
        { provide: getRepositoryToken(User), useValue: usersRepo },
        { provide: DataSource, useValue: dataSource },
        { provide: NOTIFICATION_CHANNELS, useValue: [channel] },
        { provide: PushQueueService, useValue: pushQueue },
        { provide: AlertEmailQueueService, useValue: emailQueue },
      ],
    }).compile();
    service = mod.get(AlertsService);
  });

  describe('recipientsFor', () => {
    it('only includes active CHWs/facility_admins with a reachable address', async () => {
      usersRepo.find.mockResolvedValue([
        { id: '1', name: 'Zainab', phone: '+92300', lhwId: null, role: 'chw' },
        { id: '2', name: 'No contact', phone: null, lhwId: null, role: 'chw' },
      ]);
      const recipients = await service.recipientsFor('lake-1');

      // jest's AsymmetricMatcher typing is loose here, not a real type gap in this code
      /* eslint-disable @typescript-eslint/no-unsafe-assignment */
      expect(usersRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            facility: { lakeId: 'lake-1' },
          }),
        }),
      );
      /* eslint-enable @typescript-eslint/no-unsafe-assignment */
      expect(recipients).toEqual([
        { userId: '1', name: 'Zainab', address: '+92300' },
      ]);
    });
  });

  describe('recordHazardScore', () => {
    const lake = {
      id: 'lake-1',
      name: 'Shishper',
      valley: 'Hassanabad',
      district: 'Hunza',
      currentTier: 'watch',
    };

    function mockRepos({
      insertResult,
    }: {
      insertResult?: { identifiers: ({ id: string } | undefined)[] };
    } = {}) {
      const lakeRepo = {
        findOne: jest.fn().mockResolvedValue(lake),
        update: jest.fn(),
      };
      const facilityRepo = {
        find: jest.fn().mockResolvedValue([{ name: 'Hunza Health Unit' }]),
      };
      const hazardRepo = { insert: jest.fn().mockResolvedValue({}) };
      const values = jest.fn().mockReturnThis();
      const alertRepo = {
        createQueryBuilder: jest.fn().mockReturnValue({
          insert: jest.fn().mockReturnThis(),
          into: jest.fn().mockReturnThis(),
          values,
          orIgnore: jest.fn().mockReturnThis(),
          execute: jest
            .fn()
            .mockResolvedValue(
              insertResult ?? { identifiers: [{ id: 'alert-1' }] },
            ),
        }),
        findOneOrFail: jest
          .fn()
          .mockResolvedValue({ id: 'alert-1', tier: 'high' }),
        findOne: jest.fn().mockResolvedValue(null),
        // the lake's currently active alerts, cleared before the new one is inserted
        find: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      };
      const auditRepo = { insert: jest.fn() };
      managerRepos = {
        Lake: lakeRepo,
        Facility: facilityRepo,
        HazardScore: hazardRepo,
        Alert: alertRepo,
        AuditEntry: auditRepo,
      };
      return {
        lakeRepo,
        facilityRepo,
        hazardRepo,
        alertRepo,
        auditRepo,
        values,
      };
    }

    it('does nothing but record the score when the tier has not changed', async () => {
      const { lakeRepo } = mockRepos();
      const result = await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r1',
        score: 0.4,
        tier: 'watch',
        components: {},
      });
      expect(result).toEqual({ alert: null, deduped: false });
      expect(lakeRepo.update).not.toHaveBeenCalled();
    });

    it('creates one alert and updates the lake tier on a real transition', async () => {
      const { lakeRepo, values } = mockRepos();
      const result = await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r1',
        score: 0.9,
        tier: 'high',
        components: {},
      });
      expect(result.deduped).toBe(false);
      expect(result.alert?.id).toBe('alert-1');
      expect(lakeRepo.update).toHaveBeenCalledWith('lake-1', {
        currentTier: 'high',
      });
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          downstreamSummary: 'Mapped downstream facilities: Hunza Health Unit',
        }),
      );
      expect(channel.send).toHaveBeenCalled();
      expect(pushQueue.enqueueAlert).toHaveBeenCalledWith(
        expect.anything(),
        'alert-1',
      );
      expect(emailQueue.enqueueAlert).toHaveBeenCalledWith(
        expect.anything(),
        'alert-1',
      );
    });

    it("clears the lake's older active alerts and audits them as superseded", async () => {
      // Shishper's real state: an old HIGH and a CRITICAL alert both still active.
      const { lakeRepo, alertRepo, auditRepo } = mockRepos();
      alertRepo.find.mockResolvedValue([
        { id: 'old-high' },
        { id: 'old-critical' },
      ]);

      const result = await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r1',
        score: 0.53,
        tier: 'high',
        components: {},
      });

      /* eslint-disable @typescript-eslint/no-unsafe-assignment */
      expect(alertRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { lakeId: 'lake-1', status: 'active' },
        }),
      );
      expect(alertRepo.update).toHaveBeenCalledWith(
        {
          id: expect.objectContaining({
            _type: 'in',
            _value: ['old-high', 'old-critical'],
          }),
        },
        { status: 'cleared', clearedAt: expect.any(Date) },
      );
      /* eslint-enable @typescript-eslint/no-unsafe-assignment */
      // cleared before the insert, so the old HIGH alert can't swallow the new one
      expect(alertRepo.update.mock.invocationCallOrder[0]).toBeLessThan(
        alertRepo.createQueryBuilder.mock.invocationCallOrder[0],
      );
      expect(result).toMatchObject({
        deduped: false,
        alert: { id: 'alert-1' },
      });
      expect(lakeRepo.update).toHaveBeenCalledWith('lake-1', {
        currentTier: 'high',
      });
      expect(auditRepo.insert).toHaveBeenCalledWith([
        expect.objectContaining({
          action: 'alert.supersede',
          entityId: 'old-high',
          actorId: undefined,
          meta: { supersededBy: 'alert-1', newTier: 'high' },
        }),
        expect.objectContaining({ entityId: 'old-critical' }),
      ]);
    });

    it('clears nothing and writes no audit when the lake had no active alert', async () => {
      const { alertRepo, auditRepo } = mockRepos();
      await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r1',
        score: 0.9,
        tier: 'high',
        components: {},
      });
      expect(alertRepo.update).not.toHaveBeenCalled();
      expect(auditRepo.insert).not.toHaveBeenCalled();
    });

    it('leaves older alerts alone when the tier has not changed', async () => {
      const { alertRepo } = mockRepos();
      await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r1',
        score: 0.4,
        tier: 'watch',
        components: {},
      });
      expect(alertRepo.find).not.toHaveBeenCalled();
      expect(alertRepo.update).not.toHaveBeenCalled();
    });

    it('reports when no downstream facilities are mapped', async () => {
      const { facilityRepo, values } = mockRepos();
      facilityRepo.find.mockResolvedValue([]);

      await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r1',
        score: 0.9,
        tier: 'high',
        components: {},
      });

      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          downstreamSummary: 'No facilities are mapped downstream of Shishper.',
        }),
      );
    });

    it('dedupes without creating a second alert when one is already active for that tier', async () => {
      const { lakeRepo, alertRepo } = mockRepos({
        insertResult: { identifiers: [undefined] },
      });
      alertRepo.findOne.mockResolvedValue({
        id: 'existing-alert',
        tier: 'high',
      });
      const result = await service.recordHazardScore({
        lakeId: 'lake-1',
        runId: 'r2',
        score: 0.91,
        tier: 'high',
        components: {},
      });
      expect(result.deduped).toBe(true);
      expect(result.alert?.id).toBe('existing-alert');
      expect(lakeRepo.update).not.toHaveBeenCalled();
      expect(channel.send).not.toHaveBeenCalled();
      expect(pushQueue.enqueueAlert).not.toHaveBeenCalled();
    });

    it('404s an unknown lake', async () => {
      const { lakeRepo } = mockRepos();
      lakeRepo.findOne.mockResolvedValue(null);
      await expect(
        service.recordHazardScore({
          lakeId: 'ghost',
          runId: 'r1',
          score: 0.1,
          tier: 'watch',
          components: {},
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('issueManual', () => {
    it('409s with a pointer to PATCH when an active alert already exists for that lake+tier', async () => {
      const alertRepo = {
        createQueryBuilder: jest.fn().mockReturnValue({
          insert: jest.fn().mockReturnThis(),
          into: jest.fn().mockReturnThis(),
          values: jest.fn().mockReturnThis(),
          orIgnore: jest.fn().mockReturnThis(),
          // ON CONFLICT DO NOTHING skipped the row: TypeORM still reports one
          // identifier entry, but it is undefined.
          execute: jest.fn().mockResolvedValue({ identifiers: [undefined] }),
        }),
        findOne: jest.fn().mockResolvedValue({ id: 'existing-alert' }),
        find: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      };
      managerRepos = {
        Alert: alertRepo,
        AuditEntry: { insert: jest.fn() },
        Lake: { update: jest.fn() },
      };

      await expect(
        service.issueManual(
          {
            lakeId: 'lake-1',
            tier: 'high',
            title: 't',
            body: 'b',
            reason: 'flooding observed',
          },
          'admin-1',
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("a new manual alert supersedes the lake's older active alerts, audited to the admin", async () => {
      const alertRepo = {
        createQueryBuilder: jest.fn().mockReturnValue({
          insert: jest.fn().mockReturnThis(),
          into: jest.fn().mockReturnThis(),
          values: jest.fn().mockReturnThis(),
          orIgnore: jest.fn().mockReturnThis(),
          execute: jest
            .fn()
            .mockResolvedValue({ identifiers: [{ id: 'new' }] }),
        }),
        findOneOrFail: jest.fn().mockResolvedValue({ id: 'new', tier: 'high' }),
        find: jest.fn().mockResolvedValue([{ id: 'old' }]),
        update: jest.fn(),
      };
      const auditRepo = { insert: jest.fn() };
      const lakeRepo = { update: jest.fn() };
      managerRepos = {
        Alert: alertRepo,
        AuditEntry: auditRepo,
        Lake: lakeRepo,
      };

      const alert = await service.issueManual(
        {
          lakeId: 'lake-1',
          tier: 'high',
          title: 't',
          body: 'b',
          reason: 'flooding observed',
        },
        'admin-1',
      );

      expect(alert.id).toBe('new');
      expect(alertRepo.update).toHaveBeenCalledTimes(1);
      expect(lakeRepo.update).toHaveBeenCalledWith('lake-1', {
        currentTier: 'high',
      });
      expect(auditRepo.insert).toHaveBeenCalledWith([
        expect.objectContaining({
          action: 'alert.supersede',
          entityId: 'old',
          actorId: 'admin-1',
        }),
      ]);
    });

    it('a manual alert with no lake clears nothing', async () => {
      const alertRepo = {
        createQueryBuilder: jest.fn().mockReturnValue({
          insert: jest.fn().mockReturnThis(),
          into: jest.fn().mockReturnThis(),
          values: jest.fn().mockReturnThis(),
          orIgnore: jest.fn().mockReturnThis(),
          execute: jest
            .fn()
            .mockResolvedValue({ identifiers: [{ id: 'new' }] }),
        }),
        findOneOrFail: jest
          .fn()
          .mockResolvedValue({ id: 'new', tier: 'watch' }),
        find: jest.fn(),
        update: jest.fn(),
      };
      managerRepos = {
        Alert: alertRepo,
        AuditEntry: { insert: jest.fn() },
        Lake: { update: jest.fn() },
      };

      await service.issueManual(
        {
          tier: 'watch',
          title: 't',
          body: 'b',
          reason: 'district-wide advisory',
        },
        'admin-1',
      );

      expect(alertRepo.find).not.toHaveBeenCalled();
      expect(alertRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('override', () => {
    it('rejects when neither tier nor clear is given', async () => {
      await expect(
        service.override('a1', { reason: 'oops' }, 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('writes an audit entry with the mandatory reason when clearing', async () => {
      const auditInsert = jest.fn();
      managerRepos = {
        Alert: {
          findOne: jest
            .fn()
            .mockResolvedValue({ id: 'a1', lakeId: 'lake-1', tier: 'high' }),
          update: jest.fn(),
          findOneOrFail: jest.fn().mockResolvedValue({
            id: 'a1',
            lakeId: 'lake-1',
            tier: 'high',
            status: 'cleared',
          }),
        },
        AuditEntry: { insert: auditInsert },
        Lake: { update: jest.fn() },
      };
      await service.override(
        'a1',
        { clear: true, reason: 'false positive, confirmed by field team' },
        'admin-1',
      );
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'alert.clear',
          reason: 'false positive, confirmed by field team',
          actorId: 'admin-1',
        }),
      );
    });

    it('404s an unknown alert', async () => {
      managerRepos = { Alert: { findOne: jest.fn().mockResolvedValue(null) } };
      await expect(
        service.override('ghost', { clear: true, reason: 'x' }, 'admin-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('admin actions', () => {
    it('refuses to delete an alert CHWs have acknowledged, naming the dependents', async () => {
      managerQuery.mockResolvedValue([{ n: 2 }]);
      const alertRepo = { delete: jest.fn() };
      managerRepos = { Alert: alertRepo, AuditEntry: { insert: jest.fn() } };

      await expect(
        service.deleteAdmin('a1', 'test alert', 'admin-1'),
      ).rejects.toMatchObject({
        response: { dependents: { alert_acknowledgements: 2 } },
      });
      expect(alertRepo.delete).not.toHaveBeenCalled();
    });

    it('deletes and audits with the mandatory reason', async () => {
      managerQuery.mockResolvedValue([{ n: 0 }]);
      const auditInsert = jest.fn();
      managerRepos = {
        Alert: { delete: jest.fn().mockResolvedValue({ affected: 1 }) },
        AuditEntry: { insert: auditInsert },
      };

      await expect(
        service.deleteAdmin('a1', 'test alert', 'admin-1'),
      ).resolves.toEqual({ ok: true });
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'alert.delete',
          reason: 'test alert',
        }),
      );
    });

    it('404s deleting an alert that does not exist', async () => {
      managerQuery.mockResolvedValue([{ n: 0 }]);
      managerRepos = {
        Alert: { delete: jest.fn().mockResolvedValue({ affected: 0 }) },
        AuditEntry: { insert: jest.fn() },
      };

      await expect(
        service.deleteAdmin('ghost', 'x', 'admin-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('404s clearing an alert that is not active', async () => {
      managerRepos = {
        Alert: { update: jest.fn().mockResolvedValue({ affected: 0 }) },
        AuditEntry: { insert: jest.fn() },
      };

      await expect(
        service.clearAdmin('a1', 'resolved', 'admin-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('writes null (not skip) when the edit clears the estimated window', async () => {
      const update = jest.fn();
      managerRepos = {
        Alert: {
          findOne: jest
            .fn()
            .mockResolvedValue({ id: 'a1', estimatedWindow: 'next 24h' }),
          update,
          findOneOrFail: jest.fn().mockResolvedValue({ id: 'a1' }),
        },
        AuditEntry: { insert: jest.fn() },
      };

      await service.updateAdmin('a1', { estimatedWindow: null }, 'admin-1');
      expect(update).toHaveBeenCalledWith('a1', { estimatedWindow: null });
    });

    it('requires and audits a reason when the admin edit changes the tier', async () => {
      usersRepo.find.mockResolvedValue([]);
      const update = jest.fn();
      const auditInsert = jest.fn();
      const lakeUpdate = jest.fn();
      managerRepos = {
        Alert: {
          findOne: jest.fn().mockResolvedValue({
            id: 'a1',
            lakeId: 'lake-1',
            tier: 'high',
            status: 'active',
          }),
          update,
          findOneOrFail: jest.fn().mockResolvedValue({
            id: 'a1',
            lakeId: 'lake-1',
            tier: 'critical',
            status: 'active',
          }),
        },
        AuditEntry: { insert: auditInsert },
        Lake: { update: lakeUpdate },
      };

      await expect(
        service.updateAdmin('a1', { tier: 'critical' }, 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(update).not.toHaveBeenCalled();

      await service.updateAdmin(
        'a1',
        { tier: 'critical', reason: 'field report confirms imminent risk' },
        'admin-1',
      );
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'alert.override',
          reason: 'field report confirms imminent risk',
        }),
      );
      expect(lakeUpdate).toHaveBeenCalledWith('lake-1', {
        currentTier: 'critical',
      });
      expect(pushQueue.enqueueAlert).toHaveBeenCalledWith(
        expect.anything(),
        'a1',
      );
      expect(emailQueue.enqueueAlert).toHaveBeenCalledWith(
        expect.anything(),
        'a1',
      );
    });

    it('rejects an edit with no fields', async () => {
      await expect(
        service.updateAdmin('a1', {}, 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
