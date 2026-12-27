import "dotenv/config";
import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppContext, CONTEXT } from "../../api/src/context";
import { loadConfig } from "../../api/src/core/config";
import { Database } from "../../api/src/core/database";

async function main() {
  const config = loadConfig(),
    db = new Database(config.databaseUrl, config.databaseSchema);
  await db.init();
  const ctx = new AppContext(config, db);
  @Module({ providers: [{ provide: CONTEXT, useValue: ctx }] })
  class WorkerModule {}
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: false,
  });
  app.enableShutdownHooks();
  await ctx.media.startWorker();
  console.info("Gateway worker is ready.");
}
main().catch(() => {
  console.error(
    "Worker could not start. Check database, queue and storage configuration.",
  );
  process.exitCode = 1;
});
