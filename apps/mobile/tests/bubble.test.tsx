import { fireEvent, screen } from 'expo-router/testing-library';
import { createWorkspace, modelFor, setAgentModel } from '@maxelle/core';
import { open, settle } from './app';
import { fakePlatform, sample, used } from './fake';

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const agentOf = (phone: ReturnType<typeof fakePlatform>, id: string) =>
  phone.services.store.view.workspace.agents.find((agent) => agent.id === id)!;

test('an agent gets its own model and goes back to the default', async () => {
  const phone = fakePlatform({ workspace: used(), keys: { 'key.openai': 'sk-test-12345678' } });
  await open(phone.services, '/agent/mira');
  await press(/^Model, Default/);
  await press('claude-opus-5-6');
  await press('Save');
  expect(agentOf(phone, 'mira').model).toEqual({
    provider: 'anthropic',
    model: 'claude-opus-5-6',
  });
  expect(modelFor(phone.services.store.view.workspace, 'mira').provider).toBe('anthropic');
});

test('a model of the computer is not changed by opening and saving the form', async () => {
  const own = { provider: 'codex-sdk', model: 'gpt-5-codex', effort: 'high' as const };
  const phone = fakePlatform({ workspace: setAgentModel(createWorkspace(), 'mira', own) });
  await open(phone.services, '/agent/mira');
  expect(screen.getByText('Only your computer can run this model.')).toBeTruthy();
  await press(/^Model, Codex, gpt-5-codex/);
  await press('Close');
  await press('Save');
  expect(agentOf(phone, 'mira').model).toEqual(own);
});

test('a menu that knows where it was opened still closes', async () => {
  const phone = fakePlatform({ workspace: sample() });
  await open(phone.services, '/chat/r1');
  const node = {
    measureInWindow: (done: (...box: number[]) => void) => done(340, 50, 44, 44),
  };
  await fireEvent.press(screen.getByRole('button', { name: 'Conversation options' }), {
    currentTarget: node,
  });
  await settle();
  expect(screen.getByRole('button', { name: 'Pin' })).toBeTruthy();
  await press('Pin');
  expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull();
});
