import { useEffect, useRef } from "react";
import { takePendingPicker } from "../../../utils/pendingPicker";
import type { PickerTarget } from "../ui/RoomUi";

/** Home's Watch buttons open a room with the source picker on a title (utils/pendingPicker.ts): open it once */
export function usePendingPicker(
  roomId: string,
  openPickerAt: (target: PickerTarget) => void,
) {
  const open = useRef(openPickerAt);
  open.current = openPickerAt;
  useEffect(() => {
    const target = takePendingPicker(roomId);
    if (target) {
      open.current(target);
    }
  }, [roomId]);
}
