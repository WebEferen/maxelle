import { addAgent, newId, updateAgent } from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useServices, useWorkspace } from '../../services/context';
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
  const [error, setError] = useState('');

  const save = async () => {
    try {
      await store.update((current) => {
        const values = { name, role, instructions };
        return agent
          ? updateAgent(current, agent.id, values)
          : addAgent(current, { id: newId(), ...values });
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
      <Notice text={error} />
      <Button label="Save" disabled={!name.trim()} onPress={() => void save()} />
    </Screen>
  );
}
