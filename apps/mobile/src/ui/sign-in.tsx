import { useEffect, useState } from 'react';
import { codeLength, type Provider } from '../../../../packages/sync/auth';
import { useCloud, useServices } from '../services/context';
import { Button, Field } from './controls';
import { T } from './text';

/** Google, GitHub and, while a mail server works, a code by email. */
export function SignIn({
  disabled = false,
  onProvider,
  run,
}: {
  disabled?: boolean;
  onProvider: (provider: Provider) => void;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const services = useServices();
  const cloud = useCloud();
  const mail = services.emailSignIn ? cloud.mail : undefined;
  const [email, setEmail] = useState('');
  if (mail) return <CodeFromEmail key={mail.email} {...mail} run={run} />;
  return (
    <>
      {/* iOS: native Sign in with Apple goes here, above the other two. */}
      <Button
        label="Continue with Google"
        disabled={disabled}
        onPress={() => onProvider('google')}
      />
      <Button
        label="Continue with GitHub"
        kind="secondary"
        disabled={disabled}
        onPress={() => onProvider('github')}
      />
      {services.emailSignIn ? (
        <>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            maxLength={254}
          />
          <Button
            label="Continue with email"
            kind="secondary"
            disabled={disabled || !email.trim()}
            onPress={() => void run(() => services.cloud.email(email))}
          />
        </>
      ) : null}
    </>
  );
}

function CodeFromEmail({
  email,
  resendAt,
  run,
}: {
  email: string;
  resendAt: number;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const services = useServices();
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(() => Date.now() < resendAt);
  useEffect(() => {
    setWait(Date.now() < resendAt);
    const timer = setTimeout(() => setWait(false), Math.max(0, resendAt - Date.now()));
    return () => clearTimeout(timer);
  }, [resendAt]);
  const send = (digits: string) => void run(() => services.cloud.otp(digits));
  return (
    <>
      <T kind="note">
        Enter the {codeLength} digit code sent to {email}.
      </T>
      <Field
        label="Code"
        value={code}
        onChangeText={(typed) => {
          const digits = typed.replace(/\D/g, '').slice(0, codeLength);
          setCode(digits);
          if (digits.length === codeLength && digits !== code) send(digits);
        }}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        autoFocus
      />
      <Button label="Continue" disabled={code.length !== codeLength} onPress={() => send(code)} />
      <Button
        label="Resend code"
        kind="ghost"
        disabled={wait}
        onPress={() => void run(() => services.cloud.email(email))}
      />
      <Button
        label="Use another email"
        kind="ghost"
        onPress={() => void run(() => services.cloud.act('cancel'))}
      />
    </>
  );
}
