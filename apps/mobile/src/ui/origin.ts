import type { GestureResponderEvent, View } from 'react-native';
import type { ComponentRef } from 'react';

/** Where the person pressed, so a panel can grow out of it. */
export interface Origin {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function fromPress(
  event: GestureResponderEvent | undefined,
  open: (origin?: Origin) => void,
): void {
  const node = event?.currentTarget as unknown as ComponentRef<typeof View> | undefined;
  if (!node?.measureInWindow) return open();
  node.measureInWindow((x, y, width, height) =>
    open(width && height ? { x, y, width, height } : undefined),
  );
}
