import { copyFile, mkdir } from "node:fs/promises";
await mkdir("dist/apps/api/src/core", { recursive: true });
await copyFile(
  "apps/api/src/core/schema.sql",
  "dist/apps/api/src/core/schema.sql",
);
