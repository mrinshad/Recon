import type { z } from "zod";
import { adviceEvent, type ProgressStage } from "../../src/result";

export async function post<T>(path: string, input: unknown, schema: z.ZodType<T>, onProgress?: (stage: ProgressStage) => void): Promise<T> {
  const signal = AbortSignal.timeout(50_000);
  try {
    const response = await fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json", ...(onProgress && { Accept: "application/x-ndjson" }) }, body: JSON.stringify(input), signal,
    });
    if (response.ok && response.headers.get("content-type")?.startsWith("application/x-ndjson") && response.body) {
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const lines = (pending + chunk.value).split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) {
            let value: unknown;
            try { value = JSON.parse(line); } catch { throw new Error("Recon returned an invalid progress update."); }
            const event = adviceEvent.safeParse(value);
            if (!event.success) throw new Error("Recon returned an incomplete or invalid update.");
            if (event.data.type === "progress") onProgress?.(event.data.stage);
            if (event.data.type === "error") throw new Error(event.data.message);
            if (event.data.type === "result") return schema.parse(event.data.result);
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      throw new Error("The connection closed before Recon sent a result. Try again.");
    }
    const data: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      if (data && typeof data === "object" && "error" in data && typeof data.error === "string") throw new Error(data.error);
      throw new Error(response.status === 429 ? "Too many requests. Wait a moment before trying again."
        : "Recon could not complete the request.");
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new Error("Recon returned an incomplete response. Your prompt is ready to retry.");
    return parsed.data;
  } catch (error) {
    if (signal.aborted) throw new Error("The request timed out. Try again.");
    throw error;
  }
}
