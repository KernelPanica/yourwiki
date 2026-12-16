export interface SessionRecord {
  token_hash: string; csrf_hash: string; user_id: string; auth_version: number; expires_at: number;
}
export interface SessionStore {
  configure(): void;
  put(record: SessionRecord): void;
  fence(record: SessionRecord): SessionRecord;
  read(fence: SessionRecord): SessionRecord | null;
  csrfSession(proof: string): string | null;
  remove(hash: string): void;
}
