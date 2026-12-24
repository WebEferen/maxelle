/**
 * `npm run test:live -- --live [scenario ...]`
 *
 * Costs money: it asks a real model to drive the app. Everything the app itself talks to is still
 * fake. The model, its key and its prices come from the environment, and nothing is assumed.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { closeBrowser, openApp } from '../harness/app.js';
import { play } from './agent.js';
import { budgeted, chatModel, OverBudget } from './llm.js';
import { scenarios } from './scenarios.js';

const given = process.argv.slice(2);
const names = given.filter((value) => !value.startsWith('--'));
const chosen = scenarios.filter(({ id }) => !names.length || names.includes(id));
const env = (name: string, fallback?: string) => {
  const value = process.env[name] || fallback;
  if (!value) throw new Error(`Set ${name}. See tests/e2e/README.md.`);
  return value;
};
const amount = (name: string, fallback?: string) => {
  const value = Number(env(name, fallback));
  if (!(value > 0)) throw new Error(`${name} has to be a number above 0.`);
  return value;
};

if (!given.includes('--live'))
  throw new Error('This asks a real model and costs money. Add --live to do that.');
const model = env('E2E_LIVE_MODEL');
const perScenario = amount('E2E_LIVE_SCENARIO_USD', '0.25');
const perRun = amount('E2E_LIVE_RUN_USD', '1');
const money = budgeted(
  chatModel(env('E2E_LIVE_URL'), model, env('E2E_LIVE_KEY')),
  { input: amount('E2E_LIVE_INPUT_USD'), output: amount('E2E_LIVE_OUTPUT_USD') },
  perRun,
);
console.log(
  `Scenarios: ${chosen.length}, model: ${model}. At most ${Math.min(perRun, chosen.length * perScenario).toFixed(2)} USD: ${perScenario} for each and ${perRun} in all.`,
);

const out = fileURLToPath(new URL('../../../e2e-live/', import.meta.url));
await mkdir(out, { recursive: true });
const report: object[] = [];
let failed = 0;
for (const scenario of chosen) {
  const own = money.scenario(perScenario);
  const app = await openApp(scenario.options());
  try {
    const outcome = await play(app, scenario, own.ask);
    await app.page.screenshot({ path: `${out}${scenario.id}.png` });
    report.push({ id: scenario.id, usd: own.spent(), ...outcome });
    if (!outcome.passed) failed++;
    console.log(
      `${outcome.passed ? 'pass' : 'FAIL'} ${scenario.id} (${own.spent().toFixed(3)} USD)`,
    );
    for (const { met, expectation, evidence } of outcome.results)
      console.log(`  ${met ? 'met' : 'not met'}: ${expectation} ${evidence}`);
  } catch (error) {
    failed++;
    const why = (error as Error).message;
    report.push({ id: scenario.id, usd: own.spent(), passed: false, error: why });
    console.log(`FAIL ${scenario.id} (${own.spent().toFixed(3)} USD): ${why}`);
    if (error instanceof OverBudget && why.includes('run')) break;
  } finally {
    await app.close();
  }
}
await closeBrowser();
await writeFile(`${out}report.json`, JSON.stringify(report, null, 2));
console.log(
  `Spent ${money.spent.toFixed(3)} USD. ${failed} of ${chosen.length} failed. Report in .build/e2e-live.`,
);
process.exitCode = failed ? 1 : 0;
