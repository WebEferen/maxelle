import type { JsonObject } from '../integrations/contracts.js';

export interface ToolOutput {
  text: string;
  /** JPEG, base64. */
  image?: string;
}
/** What the person is asked while a task runs. */
export interface ControlAsk {
  kind: 'approve' | 'hand-over';
  text: string;
}
export interface ControlContext {
  signal: AbortSignal;
  /** Waits for the person. False means no. */
  ask(ask: ControlAsk): Promise<boolean>;
  /** One short line for the person about what is happening now. */
  step(label: string): void;
  /** Takes the windows of Maxelle that float above other apps off the screen for a moment. */
  clear(on: boolean): void;
}
export interface ControlTool {
  name: string;
  description: string;
  inputSchema: JsonObject;
  run(args: JsonObject, context: ControlContext): Promise<ToolOutput>;
}
/** A mistake the model can correct by itself. */
export class ToolError extends Error {}
