import { Injectable, BadGatewayException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { resolveEmailConfig } from '../config/email-config';

export type Probe<T> =
  { reachable: true; data: T } | { reachable: false; error: string };

@Injectable()
export class HealthService {
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  async checkPublic() {
    let database = 'down';
    try {
      await this.db.query('SELECT 1');
      database = 'up';
    } catch {
      /* stays down */
    }

    // "configured" means the SMTP settings are complete and well formed. It is
    // deliberately not called "up": /health does not open an SMTP connection, so
    // it must not imply the mail server is reachable. Email status never feeds
    // `status`, or a missing relay would make load balancers kill a healthy API.
    const email = resolveEmailConfig({
      host: this.config.get<string>('email.host'),
      port: this.config.get<string>('email.port'),
      secure: this.config.get<string>('email.secure'),
      user: this.config.get<string>('email.user'),
      password: this.config.get<string>('email.password'),
      from: this.config.get<string>('email.from'),
    });

    return {
      status: database === 'up' ? 'ok' : 'degraded',
      database,
      email: {
        status: email.configured ? 'configured' : 'disabled',
        reasons: email.reasons,
      },
    };
  }

  private async probe<T>(fn: () => Promise<T>): Promise<Probe<T>> {
    try {
      return { reachable: true, data: await fn() };
    } catch (err) {
      return { reachable: false, error: (err as Error).message };
    }
  }

  private getGeoUrl(): string {
    const url =
      this.config.get<string>('CRYOHEALTH_GEO_URL') ||
      process.env.CRYOHEALTH_GEO_URL ||
      'http://geo:8000';
    if (!url)
      throw new Error('Missing CRYOHEALTH_GEO_URL environment variable');
    return url.replace(/\/+$/, '');
  }

  async getAdminSystemHealth() {
    const probeApi = async () => this.checkPublic();
    const probeGeo = async (): Promise<unknown> => {
      const geoUrl = this.getGeoUrl();
      const res = await fetch(`${geoUrl}/health`);
      if (!res.ok)
        throw new Error(`CryoHealth-geo /health returned ${res.status}`);
      return (await res.json()) as unknown;
    };

    const [api, geo] = await Promise.all([
      this.probe(probeApi),
      this.probe(probeGeo),
    ]);

    return {
      api,
      geo,
      checkedAt: new Date().toISOString(),
    };
  }

  async runGeo() {
    try {
      const geoUrl = this.getGeoUrl();
      const res = await fetch(`${geoUrl}/run`, { method: 'POST' });
      if (!res.ok)
        throw new Error(`CryoHealth-geo /run returned ${res.status}`);
      const result: unknown = await res.json();
      return { ok: true, result };
    } catch (err) {
      throw new BadGatewayException((err as Error).message);
    }
  }

  async runGeoHazard() {
    try {
      const geoUrl = this.getGeoUrl();
      const res = await fetch(`${geoUrl}/run-hazard`, { method: 'POST' });
      if (!res.ok)
        throw new Error(`CryoHealth-geo /run-hazard returned ${res.status}`);
      const result: unknown = await res.json();
      return { ok: true, result };
    } catch (err) {
      throw new BadGatewayException((err as Error).message);
    }
  }
}
