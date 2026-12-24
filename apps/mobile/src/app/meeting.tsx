import { useCallback, useEffect, useState } from 'react';
import {
  botEndNames,
  botLink,
  botStateNames,
  type BotMeeting,
} from '../../../../packages/sync/meeting';
import { useServices, useWorkspace } from '../services/context';
import { Button, Card, Empty, Field, Notice } from '../ui/controls';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';
import { useMeetingBot } from '../ui/use-meeting-bot';
import { useRun } from '../ui/use-run';

/** Sends Maxelle into a meeting and shows how it is doing. The notes arrive on the computer. */
export default function Meeting() {
  const { account } = useServices();
  const { profile } = useWorkspace();
  const may = useMeetingBot();
  const [meetings, setMeetings] = useState<BotMeeting[]>([]);
  const [link, setLink] = useState('');
  const [sending, setSending] = useState(false);
  const { error, setError, run } = useRun();
  const live = meetings.some(({ state }) => state !== 'ended');

  const look = useCallback(() => account.meeting({ do: 'state' }).then(setMeetings), [account]);
  useEffect(() => {
    if (!may) return;
    void look().catch(() => {});
    const timer = setInterval(() => void look().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [may, look]);

  const send = () =>
    run(async () => {
      const meetingLink = botLink(link);
      if (!meetingLink) return setError('This is not the link of a Google Meet or Zoom meeting.');
      setSending(true);
      try {
        setMeetings(
          await account.meeting({
            do: 'start',
            link: meetingLink,
            name: profile.name,
            language: Intl.DateTimeFormat().resolvedOptions().locale,
            title: 'Meeting',
          }),
        );
        setLink('');
      } finally {
        setSending(false);
      }
    });

  return (
    <Screen back title="Join a meeting">
      {!may ? (
        <Empty art="calm" title="Not available" text="There is nothing to join with yet." />
      ) : (
        <>
          {meetings.map((meeting) => (
            <Card key={meeting.id}>
              <T kind="item" accessibilityLiveRegion="polite">
                {botStateNames[meeting.state]}
              </T>
              <T kind="small">
                {meeting.state === 'ended'
                  ? `${meeting.minutes} min. ${meeting.why ? botEndNames[meeting.why] : ''} The notes are on your computer.`
                  : `${meeting.minutes} of ${meeting.most} min`}
              </T>
              {meeting.state === 'ended' ? null : (
                <Button
                  label="Leave"
                  kind="secondary"
                  onPress={() =>
                    void run(async () =>
                      setMeetings(await account.meeting({ do: 'leave', id: meeting.id })),
                    )
                  }
                />
              )}
            </Card>
          ))}
          {live ? null : (
            <>
              <T kind="note">
                Maxelle joins as “Maxelle, notes for {profile.name || 'you'}”, says in the chat that
                it takes notes and keeps no audio or video. It uses your minutes. Join the meeting
                yourself too.
              </T>
              <Field
                label="Link of Google Meet or Zoom"
                value={link}
                onChangeText={setLink}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
              <Button
                label="Send Maxelle"
                disabled={sending || !link}
                onPress={() => void send()}
              />
            </>
          )}
          <Notice text={error} />
        </>
      )}
    </Screen>
  );
}
