/** The model that drives and judges a live scenario, and what each request may cost. */

export interface Said {
  text: string;
  inputTokens: number;
  outputTokens: number;
}
export type Llm = (system: string, user: string, maxTokens: number) => Promise<Said>;

export interface Prices {
  /** US dollars for a million tokens. */
  input: number;
  output: number;
}

export class OverBudget extends Error {}

/** A request goes out only when its worst case still fits both budgets. */
export function budgeted(ask: Llm, prices: Prices, runUsd: number) {
  const cost = (input: number, output: number) =>
    (input * prices.input + output * prices.output) / 1_000_000;
  let run = 0;
  return {
    get spent() {
      return run;
    },
    scenario(limitUsd: number) {
      let spent = 0;
      const limited: Llm = async (system, user, maxTokens) => {
        // Three characters to a token overstates most text, which is the safe side.
        const worst = cost(Math.ceil((system.length + user.length) / 3), maxTokens);
        if (spent + worst > limitUsd)
          throw new OverBudget('The budget of this scenario is used up.');
        if (run + worst > runUsd) throw new OverBudget('The budget of the run is used up.');
        const said = await ask(system, user, maxTokens);
        const real = cost(said.inputTokens, said.outputTokens);
        spent += real;
        run += real;
        return said;
      };
      return { ask: limited, spent: () => spent };
    },
  };
}

/** Any service that speaks the OpenAI chat API. */
export function chatModel(url: string, model: string, key: string): Llm {
  return async (system, user, maxTokens) => {
    const response = await fetch(url.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        max_completion_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    // The body of a refusal can quote the request, so only its status is told.
    if (!response.ok) throw new Error(`The model refused the request (${response.status}).`);
    const answer = (await response.json()) as {
      choices: { message: { content?: string } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    return {
      text: answer.choices[0]?.message.content ?? '',
      inputTokens: answer.usage?.prompt_tokens ?? Math.ceil((system.length + user.length) / 3),
      outputTokens: answer.usage?.completion_tokens ?? maxTokens,
    };
  };
}
