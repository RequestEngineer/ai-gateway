import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { loadConfig } from "./core/config";
import { Database } from "./core/database";
import { AuthService } from "./core/auth.service";
import { LedgerService } from "./core/ledger.service";
import type { Principal } from "./core/contracts";

async function main() {
  const config = loadConfig(),
    db = new Database(config.databaseUrl, config.databaseSchema);
  try {
    await db.init();
    const command = process.argv[2] ?? "migrate";
    if (command === "migrate") {
      console.info("Database schema is ready.");
      return;
    }
    const auth = new AuthService(db, config.appSecret, config.publicUrl);
    if (command === "bootstrap") {
      if (
        (await db.query("SELECT id FROM users WHERE role='owner'")).rows.length
      ) {
        console.info("Owner already exists; credentials were not changed.");
        return;
      }
      const email = process.env.OWNER_EMAIL ?? "admin@gateway.local",
        password =
          process.env.OWNER_PASSWORD ?? randomBytes(24).toString("base64url");
      await auth.createOwner(email, password, "Gateway owner");
      await mkdir(".local", { recursive: true });
      await writeFile(
        ".local/owner-credentials.txt",
        `URL: ${config.publicUrl}\nEmail: ${email}\nPassword: ${password}\n`,
        { mode: 0o600 },
      );
      console.info(
        "Owner created. Credentials saved to .local/owner-credentials.txt (not tracked by git).",
      );
      return;
    }
    if (command === "credit") {
      const [customerId, amount, reference, reason] = process.argv.slice(3);
      if (!customerId || !amount || !reason)
        throw new Error("Usage: cli credit CUSTOMER_ID USD REFERENCE REASON");
      const owner = (
        await db.query(
          "SELECT * FROM users WHERE role='owner' ORDER BY created_at LIMIT 1",
        )
      ).rows[0];
      if (!owner) throw new Error("Bootstrap an owner first");
      const actor: Principal = {
        customerId: owner.customer_id,
        userId: owner.id,
        role: "owner",
        rpm: 1000,
        concurrency: 32,
      };
      console.info(
        await new LedgerService(db).credit(
          actor,
          customerId,
          amount,
          reference ?? randomUUID(),
          reason,
        ),
      );
      return;
    }
    throw new Error("Supported commands: migrate, bootstrap, credit");
  } finally {
    await db.close();
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error && !/password|postgres:|secret/i.test(error.message)
      ? error.message
      : "Command failed. Check runtime configuration and database connectivity.",
  );
  process.exitCode = 1;
});
