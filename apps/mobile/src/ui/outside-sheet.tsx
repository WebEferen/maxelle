import type { OutsideEvent } from '@maxelle/core';
import * as WebBrowser from 'expo-web-browser';
import { View } from 'react-native';
import { dayName } from '../logic/views';
import { Button } from './controls';
import { Sheet } from './sheet';
import { T } from './text';

/** An event of a connected calendar, to read. Changes are made in that calendar. */
export function OutsideSheet({ event, onClose }: { event: OutsideEvent; onClose: () => void }) {
  const { date, start, end, allDay, title, calendar, place, link } = event;
  const day = dayName(date, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <Sheet onClose={onClose}>
      <View style={{ gap: 6 }}>
        <T kind="heading" accessibilityRole="header">
          {title}
        </T>
        <T>{allDay ? `${day}, all day` : `${day}, ${start} to ${end}`}</T>
        <T kind="small">{calendar}</T>
        {place ? <T kind="small">{place}</T> : null}
        {link ? (
          <Button
            label="Join"
            onPress={() => void WebBrowser.openBrowserAsync(link).catch(() => {})}
          />
        ) : null}
      </View>
    </Sheet>
  );
}
