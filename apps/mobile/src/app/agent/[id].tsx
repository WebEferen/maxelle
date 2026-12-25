import { addAgent, agentShape, newId, setAgentModel, updateAgent } from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { useServices, useWorkspace } from '../../services/context';
import { AgentModel } from '../../ui/agent-model';
import { Button, Field, Notice } from '../../ui/controls';
import { Portrait } from '../../ui/portrait';
import { Screen } from '../../ui/screen';
import { colors, fonts } from '../../ui/theme';

const plain = { borderWidth: 0, backgroundColor: 'transparent', paddingHorizontal: 0 };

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
  // Known before saving, so the picture shown is the one the agent keeps.
  const [fresh, setFresh] = useState(newId);

  const anotherLook = () => {
    let next = newId();
    while (agentShape(next) === agentShape(fresh)) next = newId();
    setFresh(next);
  };

  const save = async () => {
    try {
      await store.update((current) => {
        const values = { name, role, instructions };
        if (!agent) return addAgent(current, { id: fresh, ...values, ...(model ? { model } : {}) });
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
      <View style={{ alignItems: 'center', gap: 4 }}>
        <Portrait agent={{ id: agent?.id ?? fresh, name }} size={168} />
        {agent ? null : <Button label="Another look" kind="ghost" onPress={anotherLook} />}
      </View>
      <View>
        <Field
          label="Name"
          hideLabel
          placeholder="Name"
          value={name}
          onChangeText={setName}
          maxLength={80}
          style={[plain, { fontFamily: fonts.display, fontSize: 30, textAlign: 'center' }]}
        />
        <Field
          label="Role"
          hideLabel
          placeholder="Role, for example project assistant"
          value={role}
          onChangeText={setRole}
          maxLength={160}
          style={[plain, { color: colors.muted, textAlign: 'center' }]}
        />
        <Field
          label="What should this agent do?"
          hideLabel
          placeholder="What should this agent do?"
          value={instructions}
          onChangeText={setInstructions}
          maxLength={4000}
          multiline
          style={plain}
        />
      </View>
      <AgentModel value={model} onChange={setModel} />
      <Notice text={error} />
      <Button label="Save" disabled={!name.trim()} onPress={() => void save()} />
    </Screen>
  );
}
