import React, { useRef, useState } from "react";
import { ActionIcon, Button, Menu } from "@mantine/core";
import {
  IconDots,
  IconHome,
  IconLogout,
  IconPlus,
  IconShieldCog,
  IconUser,
  IconUserCircle,
} from "@tabler/icons-react";
import { navigate, usePathname } from "../../router";
import { useAuth } from "../AuthGate/AuthGate";
import { Brand } from "../Brand/Brand";
import { AccountModal } from "../Account/AccountModal";
import { RoomSwitcher } from "../RoomSwitcher/RoomSwitcher";
import styles from "./AppBar.module.css";

/**
 * The header of the non-room pages: brand on the left, Home's search in the middle (`search`), and on the right
 * "Create room" (`onCreateRoom`, Home), the Rooms switcher, an "Admin" link for the platform owner (icon-only on
 * phones), the signed-in username and an overflow menu.
 */
export const AppBar = ({
  search,
  onCreateRoom,
  creating = false,
}: {
  search?: React.ReactNode;
  onCreateRoom?: () => void;
  creating?: boolean;
}) => {
  const { authRequired, logout, user } = useAuth();
  const moreRef = useRef<HTMLButtonElement>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const onAdmin = usePathname() === "/admin";
  return (
    <header className={styles.appbar}>
      <Brand />
      {search && <div className={styles.center}>{search}</div>}
      <div className={styles.right}>
        {onCreateRoom && (
          <Button
            size="compact-md"
            h={36}
            leftSection={<IconPlus size={18} aria-hidden="true" />}
            loading={creating}
            onClick={onCreateRoom}
            className={styles.create}
            aria-label="Create room"
          >
            <span className={styles.createLabel}>Create room</span>
          </Button>
        )}
        <RoomSwitcher />
        {user?.platformOwner && (
          <Button
            component="a"
            href="/admin"
            onClick={(e: React.MouseEvent) => {
              // A plain link for new tabs; client-side navigation otherwise
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) {
                return;
              }
              e.preventDefault();
              navigate("/admin");
            }}
            variant={onAdmin ? "light" : "subtle"}
            color={onAdmin ? undefined : "gray"}
            size="compact-md"
            leftSection={<IconShieldCog size={18} aria-hidden="true" />}
            aria-label="Admin"
            aria-current={onAdmin ? "page" : undefined}
            className={styles.admin}
          >
            <span className={styles.adminLabel}>Admin</span>
          </Button>
        )}
        {authRequired && user && (
          <span className={styles.user} title="Signed in as">
            <IconUserCircle size={18} aria-hidden="true" />
            <span className={styles.username}>{user.username}</span>
          </span>
        )}
        {(!onCreateRoom || authRequired) && (
          <Menu position="bottom-end" width={200} zIndex={400}>
            <Menu.Target>
              <ActionIcon
                ref={moreRef}
                variant="subtle"
                color="gray"
                size={36}
                aria-label="More options"
              >
                <IconDots size={20} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown
              // So a dialog opened from here gives the focus back to the button, not to an item that's gone
              onClickCapture={() => moreRef.current?.focus()}
            >
              {!onCreateRoom && (
                <Menu.Item
                  leftSection={<IconHome size={16} />}
                  onClick={() => navigate("/")}
                >
                  Home
                </Menu.Item>
              )}
              {authRequired && (
                <>
                  {!onCreateRoom && <Menu.Divider />}
                  {user && (
                    <Menu.Item
                      leftSection={<IconUser size={16} />}
                      onClick={() => setAccountOpen(true)}
                    >
                      Account
                    </Menu.Item>
                  )}
                  <Menu.Item
                    color="var(--wp-danger)"
                    leftSection={<IconLogout size={16} />}
                    onClick={logout}
                  >
                    Log out
                  </Menu.Item>
                </>
              )}
            </Menu.Dropdown>
          </Menu>
        )}
      </div>
      {authRequired && user && (
        <AccountModal
          opened={accountOpen}
          onClose={() => setAccountOpen(false)}
        />
      )}
    </header>
  );
};
