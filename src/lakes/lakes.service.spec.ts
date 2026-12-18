import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Lake } from './entities/lake.entity';
import { Observation } from './entities/observation.entity';
import { LakesService, inputCoverage } from './lakes.service';

describe('LakesService', () => {
  const lakesRepo = { findAndCount: jest.fn(), findOne: jest.fn() };
  const obsRepo = { findAndCount: jest.fn() };
  const dataSource = { query: jest.fn(), transaction: jest.fn() };
  let service: LakesService;

  beforeEach(async () => {
    jest.resetAllMocks();
    const mod = await Test.createTestingModule({
      providers: [
        LakesService,
        { provide: getRepositoryToken(Lake), useValue: lakesRepo },
        { provide: getRepositoryToken(Observation), useValue: obsRepo },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    service = mod.get(LakesService);
  });

  it('caps pageSize so no request is unbounded', async () => {
    lakesRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.list(1, 10_000);
    expect(lakesRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ take: 100 }),
    );
  });

  it('lists observations across all lakes when no lakeId is given', async () => {
    obsRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.listAllObservations(undefined, 2, 50);
    expect(obsRepo.findAndCount).toHaveBeenCalledWith({
      where: {},
      order: { capturedAt: 'DESC' },
      skip: 50,
      take: 50,
    });
  });

  it('filters all-observations by lakeId and clamps bad paging', async () => {
    obsRepo.findAndCount.mockResolvedValue([[], 0]);
    const res = await service.listAllObservations('lake-1', -3, 0);
    expect(obsRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lakeId: 'lake-1' },
        skip: 0,
        take: 1,
      }),
    );
    expect(res).toMatchObject({ page: 1, pageSize: 1 });
  });

  it('404s an unknown lake id', async () => {
    lakesRepo.findOne.mockResolvedValue(null);
    await expect(
      service.byId('7c9e2b4a-1f6d-4a8e-9b3c-5e0d8a2f7b1c'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lake detail alerts expose status and cleared_at so cleared alerts can be told apart', async () => {
    const alertRow = {
      id: 'a-1',
      title: 'Cleared',
      tier: 'HIGH',
      status: 'cleared',
      cleared_at: '2026-10-01T00:00:00.000Z',
    };
    dataSource.query
      .mockResolvedValueOnce([{ id: 'lake-1' }]) // lake
      .mockResolvedValueOnce([]) // history
      .mockResolvedValueOnce([alertRow]) // alerts
      .mockResolvedValueOnce([]); // glaciers
    const detail = await service.lakeDetail('lake-1');
    const historySql = dataSource.query.mock.calls[1][0] as string;
    const alertsSql = dataSource.query.mock.calls[2][0] as string;
    expect(historySql).toContain('FROM lake_risk_scores');
    expect(alertsSql).toContain('FROM alerts');
    expect(alertsSql).toContain('status');
    expect(alertsSql).toContain('"clearedAt" AS cleared_at');
    expect(detail.alerts).toEqual([alertRow]);
  });

  it('lake detail falls back to hazard scores when risk-score observations are empty', async () => {
    const historyRow = {
      score: '0.5726',
      tier: 'HIGH',
      confidence: null,
      observed_at: '2026-11-29T11:03:01.585Z',
    };
    dataSource.query
      .mockResolvedValueOnce([{ id: 'lake-1' }]) // lake
      .mockResolvedValueOnce([historyRow]) // history from hazard_scores
      .mockResolvedValueOnce([]) // alerts
      .mockResolvedValueOnce([]); // glaciers

    const detail = await service.lakeDetail('lake-1');
    const historySql = dataSource.query.mock.calls[1][0] as string;

    expect(historySql).toContain('FROM hazard_scores');
    expect(historySql).toContain('NOT EXISTS');
    expect(historySql).toContain('"computedAt" AS observed_at');
    expect(detail.history).toEqual([historyRow]);
  });

  it('lake detail reports when geo last scored and observed the lake, not just updatedAt', async () => {
    dataSource.query
      .mockResolvedValueOnce([{ id: 'lake-1' }]) // lake
      .mockResolvedValueOnce([]) // history
      .mockResolvedValueOnce([]) // alerts
      .mockResolvedValueOnce([]); // glaciers

    await service.lakeDetail('lake-1');
    const lakeSql = dataSource.query.mock.calls[0][0] as string;

    expect(lakeSql).toMatch(
      /max\(hs\."computedAt"\) FROM hazard_scores .* AS last_scored_at/,
    );
    expect(lakeSql).toMatch(
      /max\(o\."capturedAt"\) FROM observations .* AS last_observed_at/,
    );
  });

  it('lake detail history keeps the newest 120 points, oldest-first for the chart', async () => {
    dataSource.query
      .mockResolvedValueOnce([{ id: 'lake-1' }]) // lake
      .mockResolvedValueOnce([]) // history
      .mockResolvedValueOnce([]) // alerts
      .mockResolvedValueOnce([]); // glaciers

    await service.lakeDetail('lake-1');
    const historySql = (dataSource.query.mock.calls[1][0] as string).replace(
      /\s+/g,
      ' ',
    );

    // Limit applied to the newest rows first, then re-sorted ascending.
    expect(historySql).toContain('ORDER BY observed_at DESC LIMIT 120) newest');
    expect(historySql).toMatch(/newest ORDER BY observed_at ASC$/);
  });

  it('caps observation pageSize at 500 and orders newest first', async () => {
    obsRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.listObservations('lake-1', 1, 10_000);
    expect(obsRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lakeId: 'lake-1' },
        order: { capturedAt: 'DESC' },
        take: 500,
      }),
    );
  });

  describe('current score and area', () => {
    const scored = { id: 'lake-1', name: 'Shishper' };
    const unscored = { id: 'lake-2', name: 'Passu' };

    it('adds the newest score and scene area to each lake', async () => {
      lakesRepo.findAndCount.mockResolvedValue([[scored, unscored], 2]);
      const computedAt = new Date('2026-09-01T00:00:00Z');
      const capturedAt = new Date('2026-08-30T00:00:00Z');
      dataSource.query
        .mockResolvedValueOnce([
          { lakeId: 'lake-1', score: '0.7250', tier: 'high', computedAt },
        ])
        .mockResolvedValueOnce([
          { lakeId: 'lake-1', areaKm2: '1.250000', capturedAt },
        ]);

      const { items } = await service.list();

      expect(items[0].currentScore).toEqual({
        score: 0.725,
        tier: 'high',
        computedAt,
      });
      expect(items[0].currentArea).toEqual({ areaKm2: 1.25, capturedAt });
    });

    it('returns null, not zero, for a lake with no score or scene yet', async () => {
      lakesRepo.findAndCount.mockResolvedValue([[scored, unscored], 2]);
      dataSource.query
        .mockResolvedValueOnce([
          {
            lakeId: 'lake-1',
            score: '0.5',
            tier: 'watch',
            computedAt: new Date(),
          },
        ])
        .mockResolvedValueOnce([]);

      const { items } = await service.list();

      expect(items[1].currentScore).toBeNull();
      expect(items[1].currentArea).toBeNull();
    });

    it('adds the same fields on a single lake', async () => {
      lakesRepo.findOne.mockResolvedValue(unscored);
      dataSource.query.mockResolvedValue([]);

      const lake = await service.byId('lake-2');

      expect(lake.currentScore).toBeNull();
      expect(lake.currentArea).toBeNull();
    });

    it('labels the geo WorldPop figure as an estimate, not as downstream population', async () => {
      lakesRepo.findAndCount.mockResolvedValue([[scored, unscored], 2]);
      const computedAt = new Date('2026-09-01T00:00:00Z');
      dataSource.query
        .mockResolvedValueOnce([
          {
            lakeId: 'lake-1',
            score: '0.5',
            tier: 'watch',
            computedAt,
            exposure: {
              source: 'worldpop_pak_2025_constrained_100m',
              buffer_km: 5,
              buffer_shape: 'square',
              population_within_buffer: 1234.5,
            },
          },
          // newest score has no exposure block: no estimate, and no fake 0
          {
            lakeId: 'lake-2',
            score: '0.2',
            tier: 'low',
            computedAt,
            exposure: null,
          },
        ])
        .mockResolvedValueOnce([]);

      const { items } = await service.list();

      expect(items[0].downstreamPopulationEstimate).toEqual({
        count: 1234.5,
        bufferKm: 5,
        bufferShape: 'square',
        source: 'worldpop_pak_2025_constrained_100m',
        note: expect.stringContaining('Rough estimate'),
        computedAt,
      });
      expect(items[0].downstreamPopulation).toBeNull();
      expect(items[1].downstreamPopulationEstimate).toBeNull();
    });

    it('reports input coverage from the signals that had real data', async () => {
      lakesRepo.findAndCount.mockResolvedValue([[scored, unscored], 2]);
      const computedAt = new Date('2026-09-01T00:00:00Z');
      const weights = {
        area_growth: 0.3,
        historical_glof: 0.15,
        dam_type: 0.2,
        glacier_contact: 0.1,
        slope: 0.1,
        seasonal_anomaly: 0.15,
      };
      dataSource.query
        .mockResolvedValueOnce([
          {
            lakeId: 'lake-1',
            score: '0.5',
            tier: 'watch',
            computedAt,
            exposure: null,
            weights,
            // no 90-day growth, no seasonal baseline yet
            rawInputs: {
              growth_30d_pct: 0.1,
              growth_90d_pct: null,
              seasonal_anomaly_pct: null,
              dam_type: 'moraine',
            },
          },
        ])
        .mockResolvedValueOnce([]);

      const { items } = await service.list();

      // 0.15 (half of area_growth) + 0.15 + 0.2 + 0.1 + 0.1 of 1.0
      expect(items[0].inputCoverage).toBe(0.7);
      expect(items[1].inputCoverage).toBeNull();
    });

    it('counts an unknown dam type as missing and tolerates old score rows', () => {
      const weights = { dam_type: 0.5, slope: 0.5 };
      expect(inputCoverage({ dam_type: 'unknown' }, weights)).toBe(0.5);
      expect(inputCoverage(null, weights)).toBeNull();
      expect(inputCoverage({ dam_type: 'ice' }, null)).toBeNull();
    });

    it('returns a null estimate for a lake with no score at all', async () => {
      lakesRepo.findOne.mockResolvedValue(unscored);
      dataSource.query.mockResolvedValue([]);

      const lake = await service.byId('lake-2');

      expect(lake.downstreamPopulationEstimate).toBeNull();
    });

    it('does not query the database for an empty page', async () => {
      lakesRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.list();
      expect(dataSource.query).not.toHaveBeenCalled();
    });
  });

  describe('placeholder zeros', () => {
    it('reports risk score and population as null when nothing real is known', async () => {
      lakesRepo.findAndCount.mockResolvedValue([
        [{ id: 'lake-1', currentRiskScore: 0, downstreamPopulation: 0 }],
        1,
      ]);
      dataSource.query.mockResolvedValue([]);

      const { items } = await service.list();

      expect(items[0].currentRiskScore).toBeNull();
      expect(items[0].downstreamPopulation).toBeNull();
    });

    it('uses the latest hazard score as the risk score and keeps a real population', async () => {
      lakesRepo.findAndCount.mockResolvedValue([
        [{ id: 'lake-1', currentRiskScore: 0, downstreamPopulation: 1200 }],
        1,
      ]);
      dataSource.query
        .mockResolvedValueOnce([
          {
            lakeId: 'lake-1',
            score: '0.81',
            tier: 'high',
            computedAt: new Date(),
          },
        ])
        .mockResolvedValueOnce([]);

      const { items } = await service.list();

      expect(items[0].currentRiskScore).toBe(0.81);
      expect(items[0].downstreamPopulation).toBe(1200);
    });

    it('hot-lakes and the admin list read the latest score, not the stored column', async () => {
      dataSource.query.mockResolvedValue([]);

      await service.listHotLakes();
      await service.listAdmin();

      const sql = dataSource.query.mock.calls.map((c) => String(c[0]));
      const scored = sql.filter((q) => q.includes('FROM lakes l'));
      expect(scored).toHaveLength(2);
      for (const q of scored) {
        expect(q).toContain('FROM hazard_scores h');
        expect(q).toContain('NULLIF(l.downstream_population, 0)');
      }
    });
  });

  /** Issue #43: `components` is only required to be an object at ingest, so a flow-path
   *  count can be "n/a", "1234" or 1e12. In SQL the unguarded ::numeric::int cast threw
   *  and made /lakes-admin, /hot-lakes and /lakes/:id/detail return 500 for every caller.
   *  The database is mocked here, so the SQL tests pin the guard and the clamp in the
   *  text of all three queries; the behaviour itself was run on a real Postgres engine
   *  (see the PR description). */
  describe('malformed flow-path population (issue #43)', () => {
    const computedAt = new Date('2026-11-06T00:00:00Z');
    const CAST = "'population_along_corridor')::numeric";

    /** The SQL of every query that computes the flow-path population: one per endpoint. */
    const populationQueries = async () => {
      const sqlOf = () =>
        dataSource.query.mock.calls
          .map((c) => String(c[0]))
          .filter((q) => q.includes(CAST));

      dataSource.query.mockResolvedValue([]);
      await service.listHotLakes();
      await service.listAdmin();
      const lists = sqlOf();

      dataSource.query.mockReset();
      dataSource.query
        .mockResolvedValueOnce([{ id: 'lake-1' }]) // the lake itself
        .mockResolvedValue([]); // history, alerts, glaciers
      await service.lakeDetail('lake-1');

      return [...lists, ...sqlOf()];
    };

    it('guards the cast with jsonb_typeof so a non-number is NULL instead of a cast error', async () => {
      const queries = await populationQueries();

      expect(queries).toHaveLength(3); // hot-lakes, admin list, lake detail
      for (const q of queries) {
        const guard =
          "jsonb_typeof(fp.components->'exposure'->'population_along_corridor') = 'number'";
        expect(q).toContain(guard);
        // The cast may only run once the guard held: it sits in the THEN branch.
        expect(q.indexOf(guard)).toBeLessThan(q.indexOf('THEN'));
        expect(q.indexOf('THEN')).toBeLessThan(q.indexOf(CAST));
      }
    });

    it('clamps a number to the int4 range so 1e12 cannot overflow', async () => {
      const queries = await populationQueries();

      for (const q of queries) {
        expect(q).toContain('LEAST(GREATEST(ROUND(');
        expect(q).toContain('-2147483648');
        expect(q).toContain('2147483647');
        expect(q).toMatch(/\)::int END FROM hazard_scores fp/);
      }
    });

    it.each([
      ['a non-numeric string ("n/a")', 'n/a'],
      ['a numeric string ("1234")', '1234'],
    ])(
      'treats %s as no flow-path population, the same as the SQL lists',
      async (_label, bad) => {
        lakesRepo.findAndCount.mockResolvedValue([
          [{ id: 'lake-1', downstreamPopulation: null }],
          1,
        ]);
        dataSource.query
          .mockResolvedValueOnce([
            {
              lakeId: 'lake-1',
              score: '0.5',
              tier: 'high',
              computedAt,
              exposure: {
                method: 'd8_flowline_corridor',
                population_along_corridor: bad,
              },
            },
          ])
          .mockResolvedValueOnce([]);

        const { items } = await service.list();

        expect(items[0].downstreamPopulation).toBeNull();
        expect(items[0].downstreamPopulationFlowPath).toBeNull();
      },
    );

    it('still answers when a score carries an out-of-range count (1e12)', async () => {
      lakesRepo.findAndCount.mockResolvedValue([
        [{ id: 'lake-1', downstreamPopulation: null }],
        1,
      ]);
      dataSource.query
        .mockResolvedValueOnce([
          {
            lakeId: 'lake-1',
            score: '0.5',
            tier: 'high',
            computedAt,
            exposure: {
              method: 'd8_flowline_corridor',
              population_along_corridor: 1e12,
            },
          },
        ])
        .mockResolvedValueOnce([]);

      const { items } = await service.list();

      expect(items).toHaveLength(1);
      expect(items[0].currentRiskScore).toBe(0.5);
    });
  });

  describe('creating a lake without a population figure', () => {
    const baseDto = {
      name: 'Test Lake',
      valley: 'Hunza',
      district_id: 'district-1',
      source: 'ICIMOD',
      slug: 'test-lake',
      lat: 36.1,
      lng: 74.8,
    };

    /** Runs createLake against a fake transaction and returns the INSERT's params. */
    async function createAndGetInsertParams(dto: Record<string, unknown>) {
      const manager = {
        query: jest
          .fn()
          .mockResolvedValueOnce([{ name: 'Gilgit' }])
          .mockResolvedValueOnce([{ id: 'lake-new' }]),
        getRepository: jest.fn().mockReturnValue({ insert: jest.fn() }),
      };
      dataSource.transaction.mockImplementation((cb: (m: unknown) => unknown) =>
        cb(manager),
      );
      await service.createLake(dto, 'actor-1');
      const insertCall = manager.query.mock.calls.find((c) =>
        String(c[0]).startsWith('INSERT INTO lakes'),
      );
      return insertCall![1] as unknown[];
    }

    // $13 in the INSERT is downstream_population (index 12 in the params array).
    it('stores null, not 0, when no population is given', async () => {
      const params = await createAndGetInsertParams(baseDto);
      expect(params[12]).toBeNull();
    });

    it('keeps a population figure that was given', async () => {
      const params = await createAndGetInsertParams({
        ...baseDto,
        downstream_population: 4500,
      });
      expect(params[12]).toBe(4500);
    });
  });
});
