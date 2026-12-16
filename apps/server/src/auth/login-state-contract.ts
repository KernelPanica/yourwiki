export const loginStateLimit = 256;
export const loginAttemptLimit = 30;
export const loginWindowMs = 900_000;
export const loginStateLifetimeMs = 600_000;

export interface LoginState {
  attempt: string;
  stateHash: string;
  browserHash: string;
  encrypted: string;
}
export interface LoginStates {
  reserve(input: LoginState, now: number): void | Promise<void>;
  consume(stateHash: string, browserHash: string, now: number): string | Promise<string>;
}
