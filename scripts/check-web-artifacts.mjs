import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
async function check(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await check(path);
      continue;
    }
    if (!/\.(js|css|html|map)$/.test(entry.name)) continue;
    const text = await readFile(path, "utf8");
    if (
      /atmorouter|kie\.ai|["']KIE["']|tk_ai_[A-Za-z0-9]{15,}|sk-gw-[A-Za-z0-9_-]{43}/i.test(
        text,
      )
    )
      throw new Error(
        `Sensitive provider data in public web artifact: ${entry.name}`,
      );
  }
}
await check("dist/web");
console.info(
  "Public web artifacts contain no wholesale provider identifiers or API-key values.",
);
