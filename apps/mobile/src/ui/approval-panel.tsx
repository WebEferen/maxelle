import { approvalKey } from '@maxelle/core';
import { useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { usePhone, useServices } from '../services/context';
import { Button, Field, Line, Notice, Row } from './controls';
import { Scanner } from './scanner';
import { useRun } from './use-run';

/** Which computers let this phone answer what waits there. */
export function ApprovalPanel() {
  const { addApproval, removeApproval } = useServices();
  const { approvers } = usePhone();
  const { error, run } = useRun();
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState('');
  const [, allowCamera] = useCameraPermissions();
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
      <Row
        title={approvers.length ? 'Another computer' : 'Off'}
        hint="On your computer, open Settings, Account and sync, choose Add a phone, and scan what it shows."
      />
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
