export interface SessionRecord {
  token_hash: string; csrf_hash: string; user_id: string; auth_version: number; expires_at: number;
}
export interface SessionStore {
  configure(): void | Promise<void>;
  put(record: SessionRecord): void | Promise<void>;
  fence(record: SessionRecord): SessionRecord;
  read(fence: SessionRecord): Promise<SessionRecord | null> | SessionRecord | null;
  csrfSession(proof: string): Promise<string | null> | string | null;
  remove(hash: string): void | Promise<void>;
}
