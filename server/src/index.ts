import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import { Store } from "./db.js";
import { RoomManager } from "./rooms.js";
import { secureRng } from "./secureRng.js";
import { attachSockets } from "./socket.js";

const PORT = Number(process.env.PORT ?? 3001);
const here = path.dirname(fileURLToPath(import.meta.url));
// server/src (dev) and server/dist (prod) are both two levels below the repo root.
const repoRoot = path.resolve(here, "../..");
const clientDist = path.join(repoRoot, "client/dist");
// On Railway, point DATA_DIR at a mounted volume so rooms survive deploys.
const dataDir = process.env.DATA_DIR ?? path.join(repoRoot, "data");

const store = new Store(path.join(dataDir, "among-us-gc.sqlite"));
const manager = new RoomManager({ store, rng: secureRng });

const app = express();
app.disable("x-powered-by");
app.get("/healthz", (_req, res) => {
  res.json({ ok: true });
});

// In production the server also serves the built client (one Railway service).
if (existsSync(clientDist)) {
  app.use(express.static(clientDist, { index: false, maxAge: "1h" }));
  app.get(/^\/(?!socket\.io).*/, (_req, res) => {
    res.sendFile(path.join(clientDist, "index.html"));
  });
}

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: process.env.NODE_ENV === "production" ? undefined : { origin: true },
  maxHttpBufferSize: 64 * 1024,
});

attachSockets(io, manager);
manager.load();

const cleanup = setInterval(() => manager.cleanupIdleRooms(), 60 * 60 * 1000);
cleanup.unref();

httpServer.listen(PORT, () => {
  console.log(`Among Us GC server listening on :${PORT}`);
});

function shutdown() {
  clearInterval(cleanup);
  manager.close();
  io.close();
  httpServer.close(() => {
    store.close();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
