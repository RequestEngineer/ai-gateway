import "dotenv/config";
import { createApplication } from "./app";
import { loadConfig } from "./core/config";

async function main() {
  const config = loadConfig();
  const app = await createApplication(config);
  await app.listen(config.port, "0.0.0.0");
  console.info(`Gateway API listening on port ${config.port}`);
}
if (require.main === module)
  main().catch(() => {
    console.error(
      "Gateway could not start. Check database connectivity and runtime configuration.",
    );
    process.exitCode = 1;
  });
