import { Database, type SqlClient } from "./database";
import { AuthService } from "./auth.service";
import type { AuthMail, MailSender } from "./mail.service";
import { ResponseState } from "../inference/state";

// PostgreSQL owns delivery: SMTP latency/failure never changes a public auth response.
export class AuthMailQueue {
  private readonly state: ResponseState;
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<void>;
  constructor(
    private readonly db: Database,
    auth: AuthService,
    private readonly sender: MailSender,
  ) {
    this.state = new ResponseState(db, auth.hash("auth-mail-encryption"));
  }
  get enabled() {
    return this.sender.enabled;
  }
  async enqueue(client: SqlClient, user: any, hash: string, message: AuthMail) {
    await client.query(
      `INSERT INTO auth_mail_outbox(token_hash,user_id,customer_id,payload_encrypted,expires_at)
      SELECT token_hash,$2,$3,$4,expires_at FROM auth_tokens WHERE token_hash=$1`,
      [
        hash,
        user.id,
        user.customer_id,
        this.state.seal(user.customer_id, "auth-mail", "auth-email", message),
      ],
    );
  }
  kick() {
    void this.dispatchPending().catch(() => {});
  }
  start() {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => this.kick(), 2000);
    this.timer.unref();
    this.kick();
  }
  dispatchPending() {
    if (!this.enabled) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.drain().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }
  private async drain() {
    await this.db.query(
      `UPDATE auth_mail_outbox o SET status='cancelled',payload_encrypted=NULL,lease_until=NULL WHERE status IN ('queued','sending') AND NOT EXISTS(SELECT 1 FROM auth_tokens t WHERE t.token_hash=o.token_hash)`,
    );
    await this.db.query(
      `UPDATE auth_mail_outbox SET status='failed',payload_encrypted=NULL,lease_until=NULL,last_error='delivery_expired' WHERE status IN ('queued','sending') AND expires_at<now()`,
    );
    await this.db.query("DELETE FROM auth_tokens WHERE expires_at<now()");
    await this.db.query(
      "DELETE FROM auth_mail_outbox WHERE expires_at<now()-interval '7 days'",
    );
    for (let i = 0; i < 10; i++) {
      const job = (
        await this.db.query(`WITH candidate AS (
        SELECT o.token_hash FROM auth_mail_outbox o JOIN auth_tokens t ON t.token_hash=o.token_hash JOIN users u ON u.id=o.user_id JOIN customers c ON c.id=u.customer_id
        WHERE (o.status='queued' OR (o.status='sending' AND o.lease_until<now())) AND o.next_attempt_at<=now() AND t.expires_at>now() AND c.status='active'
        ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT 1)
        UPDATE auth_mail_outbox o SET status='sending',lease_until=now()+interval '60 seconds',attempts=attempts+1
        FROM candidate WHERE o.token_hash=candidate.token_hash RETURNING o.*`)
      ).rows[0];
      if (!job) return;
      try {
        const message = this.state.open<AuthMail>(
          job.customer_id,
          "auth-mail",
          "auth-email",
          job.payload_encrypted,
        );
        await this.sender.send(message);
        await this.db.query(
          "UPDATE auth_mail_outbox SET status='sent',payload_encrypted=NULL,lease_until=NULL,last_error=NULL WHERE token_hash=$1 AND status='sending'",
          [job.token_hash],
        );
      } catch {
        await this.db.query(
          "UPDATE auth_mail_outbox SET status='queued',lease_until=NULL,last_error='delivery_retry',next_attempt_at=now()+($2::integer*interval '1 second') WHERE token_hash=$1 AND status='sending'",
          [
            job.token_hash,
            Math.min(300, 5 * 2 ** Math.min(job.attempts - 1, 6)),
          ],
        );
      }
    }
  }
  async status() {
    const rows = (
      await this.db.query(
        "SELECT status,count(*)::integer AS count FROM auth_mail_outbox GROUP BY status",
      )
    ).rows;
    return Object.fromEntries(rows.map((row) => [row.status, row.count]));
  }
  async close() {
    if (this.timer) clearInterval(this.timer);
    await this.inFlight;
  }
}
