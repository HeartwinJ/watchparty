import { useState } from "react";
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
import styles from "./AppBar.module.css";

/**
 * The header of the non-room pages: brand on the left; on the right an "Admin" link for the platform owner (icon-only
 * on phones), the signed-in username and an overflow menu.
 */
export const AppBar = ({ onNewRoom }: { onNewRoom?: () => void }) => {
  const { authRequired, logout, user } = useAuth();
  const [accountOpen, setAccountOpen] = useState(false);
  const onAdmin = usePathname() === "/admin";
  return (
    <header className={styles.appbar}>
      <Brand />
      <div className={styles.right}>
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
        <Menu position="bottom-end" width={200} zIndex={400}>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size={36}
              aria-label="More options"
            >
              <IconDots size={20} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            {onNewRoom ? (
              <Menu.Item
                leftSection={<IconPlus size={16} />}
                onClick={onNewRoom}
              >
                Start a room
              </Menu.Item>
            ) : (
              <Menu.Item
                leftSection={<IconHome size={16} />}
                onClick={() => navigate("/")}
              >
                Home
              </Menu.Item>
            )}
            {authRequired && (
              <>
                <Menu.Divider />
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
