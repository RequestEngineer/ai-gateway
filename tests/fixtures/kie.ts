import { createServer } from "node:http";
import { once } from "node:events";
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6Z9sAAAAASUVORK5CYII=",
  "base64",
);
export async function startKie() {
  const jobs = new Map<string, any>();
  let creates = 0;
  let baseUrl = "";
  const server = createServer(async (req, res) => {
    if (req.url === "/output.png") {
      res.writeHead(200, {
        "content-type": "image/png",
        "x-provider-name": "kie.ai",
      });
      res.end(png);
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "http://127.0.0.1/private" });
      res.end();
      return;
    }
    if (req.url?.startsWith("/api/v1/jobs/recordInfo")) {
      const id = new URL(req.url, baseUrl).searchParams.get("taskId"),
        job = jobs.get(id ?? "");
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          !job
            ? { code: 422, msg: "kie.ai task unknown" }
            : {
                code: 200,
                data: {
                  taskId: id,
                  state: job.input.prompt.includes("fixture-fail")
                    ? "fail"
                    : "success",
                  resultJson: JSON.stringify({
                    resultUrls: [`${baseUrl}/output.png`],
                  }),
                  failMsg: "internal kie.ai details",
                },
              },
        ),
      );
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    const body = JSON.parse(raw || "{}");
    if (req.url === "/api/v1/jobs/createTask") {
      creates++;
      const id = `kie-private-task-${creates}`;
      jobs.set(id, body);
      if (body.input?.prompt.includes("fixture-ambiguous")) {
        res.destroy();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ code: 200, data: { taskId: id } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  return {
    baseUrl,
    jobs,
    get creates() {
      return creates;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
