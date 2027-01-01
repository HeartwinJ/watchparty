/**
 * Mantine's Modal and Drawer, which every dialog of the app uses instead of importing them from Mantine. They add one
 * thing: a dialog that's closing doesn't take the focus. Mantine moves the focus into a new dialog a moment after
 * showing it, also when it was closed in that moment (a quick Esc), and then the button that opened it wouldn't get
 * the focus back.
 */
import { useLayoutEffect, useRef, type FocusEvent } from "react";
import {
  Drawer as MantineDrawer,
  Modal as MantineModal,
  type DrawerProps,
  type DrawerRootProps,
  type ModalProps,
  type ModalRootProps,
} from "@mantine/core";

function useKeepFocusOut({
  opened,
  onFocus,
}: {
  opened: boolean;
  onFocus?: (e: FocusEvent<HTMLDivElement>) => void;
}) {
  const openerRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (opened) {
      openerRef.current = document.activeElement;
    }
  }, [opened]);
  return (e: FocusEvent<HTMLDivElement>) => {
    onFocus?.(e);
    const opener = openerRef.current;
    if (
      !opened &&
      // Not a dialog opened from this one: React's events come through here too
      e.currentTarget.contains(e.target) &&
      opener instanceof HTMLElement &&
      opener.isConnected
    ) {
      opener.focus({ preventScroll: true });
    }
  };
}

const ModalRoot = (props: ModalRootProps) => (
  <MantineModal.Root {...props} onFocus={useKeepFocusOut(props)} />
);
export const Modal = Object.assign(
  (props: ModalProps) => (
    <MantineModal {...props} onFocus={useKeepFocusOut(props)} />
  ),
  {
    Root: ModalRoot,
    Overlay: MantineModal.Overlay,
    Content: MantineModal.Content,
    Header: MantineModal.Header,
    Title: MantineModal.Title,
    CloseButton: MantineModal.CloseButton,
    Body: MantineModal.Body,
  },
);

const DrawerRoot = (props: DrawerRootProps) => (
  <MantineDrawer.Root {...props} onFocus={useKeepFocusOut(props)} />
);
export const Drawer = Object.assign(
  (props: DrawerProps) => (
    <MantineDrawer {...props} onFocus={useKeepFocusOut(props)} />
  ),
  { Root: DrawerRoot },
);
