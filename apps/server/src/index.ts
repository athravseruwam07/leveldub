import { existsSync } from "node:fs";
import path from "node:path";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { config, configWarnings } from "./config.js";
import { initDb } from "./db/database.js";
import { AppError, describeError } from "./errors.js";
import { registerRoutes } from "./http/routes.js";
import { registerLiveRoutes } from "./http/liveRoutes.js";
import { runner } from "./jobs/runner.js";
import { log } from "./logger.js";
import { separationAvailable } from "./media/separation.js";
import { initStorage, paths } from "./storage/paths.js";

async function main() {
  initStorage();
  initDb();

  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: { code: e.code ?? "BAD_REQUEST", message: e.message ?? "Bad request" } });
    }
    log.error("Unhandled request error", { url: req.url, error: describeError(err) });
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Something went wrong on our side." } });
  });

  await app.register(fastifyMultipart, {
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 10 },
  });

  // Media with HTTP range support (seeking). Only videos/ and tracks/ are exposed.
  await app.register(fastifyStatic, {
    root: path.join(paths.root, "videos"),
    prefix: "/media/videos/",
    decorateReply: false,
    cacheControl: true,
    maxAge: "1h",
  });
  await app.register(fastifyStatic, {
    root: path.join(paths.root, "tracks"),
    prefix: "/media/tracks/",
    decorateReply: false,
    cacheControl: true,
    maxAge: "1h",
  });

  await registerRoutes(app);
  await registerLiveRoutes(app);

  // Production: serve the built web app with SPA fallback.
  if (existsSync(config.webDistDir)) {
    // wildcard: files are looked up per request, so a rebuild needs no restart.
    await app.register(fastifyStatic, { root: config.webDistDir, prefix: "/", wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/") && !req.url.startsWith("/media/") && !req.url.startsWith("/assets/"))
        return reply.sendFile("index.html", config.webDistDir);
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Not found." } });
    });
  }

  runner.start();
  void separationAvailable();
  await app.listen({ port: config.port, host: config.host });
  log.info(`LevelDub server listening on http://${config.host}:${config.port}`, { dataDir: config.dataDir });
  for (const w of configWarnings()) log.warn(w);

  const shutdown = async () => {
    log.info("Shutting down");
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  log.error("Server failed to start", { error: describeError(err) });
  process.exit(1);
});
