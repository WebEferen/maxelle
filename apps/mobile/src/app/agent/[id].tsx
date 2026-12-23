import { addAgent, newId, setAgentModel, updateAgent } from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useServices, useWorkspace } from '../../services/context';
import { AgentModel } from '../../ui/agent-model';
import { Button, Field, Notice } from '../../ui/controls';
import { Screen } from '../../ui/screen';

export default function AgentForm() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const agent = useWorkspace().agents.find((entry) => entry.id === id);
  const { store } = useServices();
  const router = useRouter();
  const [name, setName] = useState(agent?.name ?? '');
  const [role, setRole] = useState(agent?.role ?? '');
  const [instructions, setInstructions] = useState(agent?.instructions ?? '');
  const [model, setModel] = useState(agent?.model);
  const [error, setError] = useState('');

  const save = async () => {
    try {
      await store.update((current) => {
        const values = { name, role, instructions };
        if (!agent)
          return addAgent(current, { id: newId(), ...values, ...(model ? { model } : {}) });
        const next = updateAgent(current, agent.id, values);
        // Only a choice made here is written, so a change from another device stays.
        return model === agent.model ? next : setAgentModel(next, agent.id, model);
      });
      if (router.canGoBack()) router.back();
      else router.replace('/team');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };

  return (
    <Screen back title={agent ? agent.name : 'New agent'}>
      <Field label="Name" value={name} onChangeText={setName} maxLength={80} />
      <Field label="Role" value={role} onChangeText={setRole} maxLength={160} />
      <Field
        label="Instructions"
        value={instructions}
        onChangeText={setInstructions}
        maxLength={4000}
        multiline
      />
      <AgentModel value={model} onChange={setModel} />
      <Notice text={error} />
      <Button label="Save" disabled={!name.trim()} onPress={() => void save()} />
    </Screen>
  );
}
