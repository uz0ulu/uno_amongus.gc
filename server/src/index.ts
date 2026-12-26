import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";

const PORT = Number(process.env.PORT ?? 3001);
const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(here, "../../client/dist");

const app = express();
app.get("/healthz", (_req, res) => {
  res.json({ ok: true });
});

// In production the server also serves the built client (one Railway service).
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/^\/(?!socket\.io).*/, (_req, res) => {
    res.sendFile(path.join(clientDist, "index.html"));
  });
}

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: process.env.NODE_ENV === "production" ? undefined : { origin: true },
});

io.on("connection", (socket) => {
  socket.emit("hello", { serverTime: Date.now() });
});

httpServer.listen(PORT, () => {
  console.log(`Among Us GC server listening on :${PORT}`);
});
