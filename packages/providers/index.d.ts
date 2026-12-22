export type ModelTurn = {
  provider: string;
  model: string;
  messages: {role: 'system' | 'user' | 'assistant'; content: string}[];
};
export type ModelReply = {text: string};
export interface ModelAdapter {
  id: string;
  generate(turn: ModelTurn, context: {apiKey?: string; signal: AbortSignal}): Promise<string>;
}
