# Walks through the app

The window as it is built, in WebKit with the content security policy of the app, against the real
local service on a free port with an empty folder. What is outside is fake: the model, a mail
service over MCP, maxelle.ai with its sign-in, sync and documents. The phone walk drives the phone
app as its web export. Anything else that tries to
reach the internet fails the test. The desktop host is `harness/host.ts`.

```sh
npx playwright install webkit     # once
npm run test:e2e                  # walks/*.walk.ts
npm run test:visual               # every screen at four widths
```

A failed test leaves pictures in `.build/e2e-failures`. To run one walk after `npm run compile` and
`npm run build:web`: `node --test --test-force-exit .build/tests/e2e/walks/chat.walk.js`. The phone
walk also needs `npm run export:web -w @maxelle/mobile`.

## Add a walk

Write `walks/<name>.walk.ts`. It reads like steps: open the app, do what a person does, look for
what they would see.

```ts
walk('a task is added by hand', async (open) => {
  const { page, workspace } = await open({ workspace: ready() });
  await go(page, 'Tasks');
  ...
});
```

- Find things by role and name. A selector is for what has neither.
- Wait for what appears, never for a time. `waitFor` covers what the window cannot show.
- `model.on` scripts the replies. `planning` tells the step that picks a tool from the reply.
- `walk` closes everything and fails on console errors.
- A new command in `main.rs` needs an answer in `harness/host.ts`. A test says so.

## Pictures

`pictures/` is made on Linux only, the system of the CI job, at half size to keep the repository
small. To refresh them, run the workflow "Walk the app" by hand with `update_pictures` on, then put
the files of the artifact `pictures` into `tests/e2e/pictures`. On another system the same test
compares with pictures of its own in `.build/e2e-pictures`: run it before a change and again after.
`E2E_UPDATE=1` replaces them. To add a screen, add a line to `screens` in `visual.walk.ts`.

## Live scenarios

A model uses the app by roles and names and a second request judges the result. It costs money, so
it runs only when asked:

```sh
E2E_LIVE_URL=<OpenAI compatible address ending in /v1> E2E_LIVE_MODEL=<model> E2E_LIVE_KEY=<key> \
E2E_LIVE_INPUT_USD=<price of a million tokens> E2E_LIVE_OUTPUT_USD=<price> \
npm run test:live -- --live add-task
```

A request goes out only when its worst case fits `E2E_LIVE_SCENARIO_USD` (0.25) and
`E2E_LIVE_RUN_USD` (1). The workflow "Let a model use the app" reads the same names from the
repository variables, and `E2E_LIVE_KEY` from a secret. `walks/agent.walk.ts` runs the same code
with a scripted model in every normal run.
