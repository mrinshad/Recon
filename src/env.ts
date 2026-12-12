import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

export function loadServerEnv() {
  try { loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Could not load Recon server environment.");
  }
}
