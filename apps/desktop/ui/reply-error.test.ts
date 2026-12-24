import assert from 'node:assert/strict';
import test from 'node:test';
import { previewReply, replyProblem } from './reply-error.js';

test('known failures become plain lines and offer a model choice when settings can fix them', () => {
  const cases: [string, boolean][] = [
    ['Set ANTHROPIC_API_KEY for the Maxelle process to use Claude Agent SDK. (400)', true],
    ['Add an OpenAI API key in Settings. (400)', true],
    ['The provider rejected the credentials or model. (403)', true],
    ['Sign in to Claude in Settings. (400)', true],
    ['Sign in with ChatGPT or add an OpenAI API key in Settings. (400)', true],
    ['Choose a model downloaded to this computer. (400)', true],
    ['Invalid provider or model. (400)', true],
    ['The provider rate limit or billing limit was reached. (429)', true],
    ['The provider timed out. (504)', false],
    ['The local integration runtime did not respond.', false],
    ['Could not get a reply. Check the provider, model, credentials and connection. (503)', true],
    ['The provider is overloaded right now. (503)', true],
    ['Something odd: E_FAIL at 0x1 (500)', false],
  ];
  for (const [raw, chooseModel] of cases) {
    const problem = replyProblem(raw);
    assert.equal(!!problem.chooseModel, chooseModel, raw);
    assert.equal(problem.retry, true, raw);
    assert.doesNotMatch(problem.text, /\(\d{3}\)|[A-Z]+_[A-Z_]+|E_FAIL/, raw);
  }
});

test('a spent plan limit says when it resets', () => {
  const problem = replyProblem(
    'The provider rate limit or billing limit was reached. It resets Dec 26th, 2026 11:33 PM. (429)',
  );
  assert.equal(
    problem.text,
    'No reply: the provider limit was reached. It resets Dec 26th, 2026 11:33 PM.',
  );
  assert.equal(problem.chooseModel, true);
});

test('the preview has nothing to retry and workspace errors keep their own words', () => {
  assert.deepEqual(replyProblem(previewReply), {
    text: 'Saved here. ' + previewReply,
    retry: false,
  });
  const conflict = 'This workspace changed in another window. Reload it to continue.';
  assert.equal(replyProblem(conflict).text, conflict);
});
