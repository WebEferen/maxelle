import type { ModelChoice, Workspace } from '@maxelle/core';
import { Fragment, useState } from 'react';
import { View } from 'react-native';
import { fromPress, type Origin } from './origin';
import { isProvider, planQuota, providers, type ProviderId } from '../logic/provider';
import { useCloud, usePhone, useWorkspace } from '../services/context';
import { Button, Field, Line } from './controls';
import { MenuRow } from './menu-row';
import { Sheet, useSheet } from './sheet';
import { T } from './text';

const computerOnly: Record<string, string> = {
  ollama: 'Ollama',
  'codex-sdk': 'Codex',
  'claude-sdk': 'Claude Code',
};
const nameOf = ({ provider, model }: ModelChoice) =>
  provider === planQuota.id
    ? planQuota.label
    : `${isProvider(provider) ? providers[provider].label : (computerOnly[provider] ?? provider)}, ${model}`;

/** The defaults of each provider and every model something here already uses. */
function known(workspace: Workspace, provider: ProviderId, draft?: ModelChoice): string[] {
  const used = [workspace.settings, ...workspace.agents.map((agent) => agent.model), draft];
  return [
    ...new Set([
      providers[provider].defaultModel,
      ...used.flatMap((choice) => (choice?.provider === provider ? [choice.model] : [])),
    ]),
  ];
}

export function AgentModel({
  value,
  onChange,
}: {
  value: ModelChoice | undefined;
  onChange: (next: ModelChoice | undefined) => void;
}) {
  const [open, setOpen] = useState<{ origin?: Origin | undefined }>();
  const fallback = nameOf(useWorkspace().settings);
  const elsewhere = value && Object.hasOwn(computerOnly, value.provider);
  return (
    <>
      <MenuRow
        icon="settings"
        title="Model"
        next
        note={value ? nameOf(value) : `Default: ${fallback}`}
        onPress={(event) => fromPress(event, (origin) => setOpen({ origin }))}
      />
      {elsewhere ? <T kind="small">Only your computer can run this model.</T> : null}
      {open ? (
        <Choices
          origin={open.origin}
          value={value}
          fallback={fallback}
          onClose={() => setOpen(undefined)}
          onChange={onChange}
        />
      ) : null}
    </>
  );
}

function Choices({
  origin,
  value,
  fallback,
  onChange,
  onClose,
}: {
  origin: Origin | undefined;
  value: ModelChoice | undefined;
  fallback: string;
  onChange: (next: ModelChoice | undefined) => void;
  onClose: () => void;
}) {
  const workspace = useWorkspace();
  const { keys } = usePhone();
  const models = useCloud().billing?.models;
  const [typed, setTyped] = useState<Partial<Record<ProviderId, string>>>({});
  const { ref, close } = useSheet(onClose);
  const choose = (next: ModelChoice | undefined) => {
    onChange(next);
    close();
  };
  const chosen = (provider: string, model: string) =>
    value?.provider === provider && value.model === model;
  const pick = (provider: string, model: string) =>
    choose(chosen(provider, model) ? value : { provider, model });
  return (
    <Sheet ref={ref} origin={origin} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        Model
      </T>
      <MenuRow
        icon={value ? undefined : 'check'}
        title="Default"
        note={fallback}
        selected={!value}
        onPress={() => choose(undefined)}
      />
      {models || value?.provider === planQuota.id ? (
        <MenuRow
          icon={value?.provider === planQuota.id ? 'check' : undefined}
          title={planQuota.label}
          note="Included in your Maxelle plan"
          selected={value?.provider === planQuota.id}
          onPress={() =>
            value?.provider === planQuota.id ? close() : pick(planQuota.id, planQuota.model)
          }
        />
      ) : null}
      {value && !isProvider(value.provider) && value.provider !== planQuota.id ? (
        <MenuRow
          icon="check"
          title={nameOf(value)}
          note="Only on your computer"
          selected
          onPress={close}
        />
      ) : null}
      {(Object.keys(providers) as ProviderId[]).map((id) => {
        const { label } = providers[id];
        const name = typed[id]?.trim() ?? '';
        return (
          <Fragment key={id}>
            <Line />
            <T kind="label">{keys.includes(id) ? label : `${label}, no key on this phone`}</T>
            {known(workspace, id, value).map((model) => (
              <MenuRow
                key={model}
                icon={chosen(id, model) ? 'check' : undefined}
                title={model}
                selected={chosen(id, model)}
                onPress={() => pick(id, model)}
              />
            ))}
            <View style={{ gap: 8 }}>
              <Field
                label={`Another ${label} model`}
                hideLabel
                placeholder={`Another ${label} model`}
                value={typed[id] ?? ''}
                onChangeText={(text) => setTyped({ ...typed, [id]: text })}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={160}
                onSubmitEditing={() => name && pick(id, name)}
              />
              {name ? (
                <Button label={`Use ${name}`} kind="secondary" onPress={() => pick(id, name)} />
              ) : null}
            </View>
          </Fragment>
        );
      })}
    </Sheet>
  );
}
