import { createHash } from "node:crypto";

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Fill {{name}} placeholders in one pass. Inserted values are never re-scanned,
 * so a value containing "{{...}}" cannot inject another placeholder.
 */
export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : whole,
  );
}

export interface PromptMeta {
  version: string;
  /** sha256 of every static text the prompt is built from. */
  hash: string;
}
