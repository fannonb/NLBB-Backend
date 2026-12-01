import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { app } from "./app";
import { env } from "./config/env";

export const apiProtocol = env.TLS_CERT_FILE?.trim() ? "https" : "http";

export function createApiServer() {
  if (apiProtocol === "http") return http.createServer(app);
  return https.createServer({
    cert: readFileSync(env.TLS_CERT_FILE!.trim()),
    key: readFileSync(env.TLS_KEY_FILE!.trim()),
  }, app);
}
