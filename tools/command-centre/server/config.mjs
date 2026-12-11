import path from "node:path";
import { fileURLToPath } from "node:url";
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
export const DIST = path.join(REPO_ROOT, "tools/command-centre/dist");
export const PROJECT = process.env.COMPOSE_PROJECT_NAME || "refmsbench";
export const MAKE = process.env.MAKE || "make";
