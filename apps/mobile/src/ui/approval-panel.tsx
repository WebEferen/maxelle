import { approvalKey } from '@maxelle/core';
import { useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { useCloud, usePhone, useServices } from '../services/context';
import { Button, Field, Line, Notice, Row } from './controls';
import { KnowMore, type Point } from './know-more';
import { Scanner } from './scanner';
import { useRun } from './use-run';

/** Which computers let this phone answer what waits there. */
export function ApprovalPanel() {
  const { removeApproval } = useServices();
  const { approvers } = usePhone();
  const { state } = useCloud();
  const { error, run } = useRun();
  return (
    <>
      {approvers.map(({ id, name }) => (
        <Row key={id} title={name} hint="This phone can approve what waits there.">
          <Button
            label="Stop"
            kind="ghost"
            hint={`Stop approving for ${name}`}
            onPress={() => void run(() => removeApproval(id))}
          />
        </Row>
      ))}
      {state === 'on' ? null : (
        <Row
          title="Sync comes first"
          hint={
            state === 'code'
              ? 'Enter the sync code of your computer above. Then this phone can answer what waits there.'
              : 'Sign in above, with the same account as on your computer. Then this phone can answer what waits there.'
          }
        />
      )}
      {state === 'on' ? <AddComputer more={approvers.length > 0} /> : null}
      <Notice text={error} />
    </>
  );
}

const steps: Point[] = [
  {
    icon: 'computer',
    title: 'On your computer',
    text: 'Open Settings, Account and sync, and look for Use Maxelle on your phone.',
  },
  {
    icon: 'key',
    title: 'If it asks for a sync code',
    text: 'Choose Show sync code in the settings of this phone and type it on the computer.',
  },
  {
    icon: 'camera',
    title: 'Add a phone',
    text: 'Choose Add a phone on the computer, then Scan to approve here, and scan what it shows.',
  },
];

function AddComputer({ more }: { more: boolean }) {
  const { addApproval } = useServices();
  const { error, run } = useRun();
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState('');
  const [, allowCamera] = useCameraPermissions();
  return (
    <>
      <Row
        title={more ? 'Another computer' : 'Off'}
        hint="Scan a code from your computer to approve from here."
      />
      <KnowMore about="Approve from this phone" icon="computer" points={steps} />
      <Button
        label="Scan to approve"
        kind="secondary"
        onPress={() =>
          void run(async () => {
            setProblem('');
            if (!(await allowCamera()).granted)
              throw new Error(
                'Maxelle may not use the camera. Allow it in the settings of your phone, or paste the code.',
              );
            setScanning(true);
          })
        }
      />
      {scanning ? (
        <Scanner
          title="Scan to approve"
          where="On your computer, open Settings, Account and sync, and choose Add a phone."
          read={(data) => (approvalKey(data) ? data : undefined)}
          onClose={() => setScanning(false)}
          onError={() => {
            setScanning(false);
            setProblem('The camera did not start. Paste the code instead.');
          }}
          onCode={(scanned) => {
            setScanning(false);
            void run(() => addApproval(scanned));
          }}
        />
      ) : null}
      <Field
        label="Code from your computer"
        value={code}
        onChangeText={setCode}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
      />
      {code.trim() ? (
        <>
          <Line />
          <Button
            label="Use this code"
            onPress={() =>
              void run(async () => {
                await addApproval(code);
                setCode('');
              })
            }
          />
        </>
      ) : null}
      <Notice text={problem || error} />
    </>
  );
}
