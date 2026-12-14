import { useState } from "react";

export type ScrollSyncTarget = {
  position: number;
  sourceCoordinate?: number;
  lineFraction?: number;
};

type Receiver = (target: ScrollSyncTarget | null) => void;

// One pane owns each receiver. Keep the latest position for mount and resume,
// without rendering the workspace for each scroll event.
export function useScrollSyncChannel(initial: ScrollSyncTarget | null = null) {
  const [channel] = useState(() => {
    let current = initial;
    let receiver: Receiver | undefined;
    return {
      get current() {
        return current;
      },
      send(target: ScrollSyncTarget | null) {
        current = target;
        receiver?.(target);
      },
      subscribe(apply: Receiver) {
        receiver = apply;
        apply(current);
        return () => {
          receiver = undefined;
        };
      },
    };
  });
  return channel;
}

export type ScrollSyncChannel = ReturnType<typeof useScrollSyncChannel>;
