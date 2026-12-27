import { randomBytes } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
try {
  await access(".env");
  console.info(".env already exists; existing values were preserved.");
} catch {
  const password = randomBytes(24).toString("hex"),
    secret = randomBytes(32).toString("hex");
  await mkdir(".local", { recursive: true });
  await writeFile(
    ".env",
    `POSTGRES_PASSWORD=${password}\nAPP_SECRET=${secret}\nPUBLIC_URL=http://127.0.0.1:8080\nGATEWAY_PORT=8080\nDATABASE_URL=postgresql://gateway:${password}@127.0.0.1:55433/gateway\nDATABASE_SCHEMA=public\nPORT=3000\nREDIS_URL=redis://127.0.0.1:56379\nATMOROUTER_API_KEY=\nKIE_API_KEY=\nATMO_BASE_URL=https://atmorouter.dev\nKIE_BASE_URL=https://api.kie.ai\nMEDIA_DIRECTORY=.local/media\nMEDIA_DOWNLOAD_HOSTS=file.aiquickdraw.com,tempfile.aiquickdraw.com\nS3_ENDPOINT=\nS3_BUCKET=gateway-media\nS3_ACCESS_KEY=\nS3_SECRET_KEY=\n`,
    { mode: 0o600, flag: "wx" },
  );
  console.info(
    "Created .env with random local secrets. Add provider keys locally; they were not requested or generated.",
  );
}
