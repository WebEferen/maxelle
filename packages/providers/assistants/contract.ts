import type { OtherAssistant } from '../catalog.js';

/** What one assistant needs on top of the OpenAI-compatible chat it offers. */
export interface AssistantDriver {
  readonly id: OtherAssistant['id'];
  /** Keeps one conversation in one session on the side of the assistant. */
  session(id: string): { headers?: Record<string, string>; body?: Record<string, string> };
}

export interface AssistantTarget {
  driver: AssistantDriver;
  /** An origin on this computer, as `localAddress` gives it. */
  address: string;
  key: string;
  signal: AbortSignal;
}

/** Written here, never by the assistant, so it is safe to show. */
export class AssistantError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
