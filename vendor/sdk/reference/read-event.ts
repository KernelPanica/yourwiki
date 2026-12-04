import { isRecord } from "@yourworkspace/core";

export function readDocumentId(message: unknown): string | undefined {
  if (!isRecord(message) || typeof message.documentId !== "string") return undefined;
  return message.documentId;
}
