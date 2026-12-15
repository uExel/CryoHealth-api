import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';
import { EmailConfig, resolveEmailConfig } from '../../config/email-config';

export type AlertEmail = {
  to: string;
  subject: string;
  text: string;
};

export type EmailConfigStatus = {
  /** Every setting needed to send is present and well formed. */
  configured: boolean;
  /** Environment variable names only — never their values. */
  reasons: string[];
};

@Injectable()
export class SmtpEmailService {
  private readonly emailConfig: EmailConfig;
  private readonly transporter?: Transporter;

  constructor(config: ConfigService) {
    this.emailConfig = resolveEmailConfig({
      host: config.get<string>('email.host'),
      port: config.get<string>('email.port'),
      secure: config.get<string>('email.secure'),
      user: config.get<string>('email.user'),
      password: config.get<string>('email.password'),
      from: config.get<string>('email.from'),
    });

    if (!this.emailConfig.configured) return;

    this.transporter = nodemailer.createTransport({
      host: this.emailConfig.host,
      port: this.emailConfig.port,
      secure: this.emailConfig.secure,
      ...(this.emailConfig.user && this.emailConfig.password
        ? {
            auth: {
              user: this.emailConfig.user,
              pass: this.emailConfig.password,
            },
          }
        : {}),
    });
  }

  /** Configuration state, not reachability. A valid transport can still point
   *  at a mail server that is down; failures surface when sending. */
  getStatus(): EmailConfigStatus {
    return {
      configured: this.isConfigured(),
      reasons: this.emailConfig.reasons,
    };
  }

  isConfigured(): boolean {
    return Boolean(this.transporter && this.emailConfig.configured);
  }

  async send(email: AlertEmail): Promise<void> {
    if (!this.transporter || !this.emailConfig.configured) {
      throw new Error(
        `SMTP is not configured: ${this.emailConfig.reasons.join('; ')}`,
      );
    }
    await this.transporter.sendMail({ from: this.emailConfig.from, ...email });
  }
}
