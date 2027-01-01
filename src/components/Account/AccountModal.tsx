import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Group,
  Loader,
  PasswordInput,
  Text,
} from "@mantine/core";
import {
  IconDevices,
  IconLock,
  IconServerCog,
  IconShieldCheck,
} from "@tabler/icons-react";
import {
  changePassword,
  fetchAccount,
  formatMemberSince,
  signOutOtherDevices,
  type AccountInfo,
} from "../../utils/account";
import { PASSWORD_MIN } from "../../utils/auth";
import { UserAvatar } from "../Avatar/Avatar";
import { toast } from "../App/ui/toast";
import { Modal } from "../Dialog/Dialog";
import styles from "./Account.module.css";

/**
 * The Account dialog (the ⋯ menu on Home and in rooms, signed-in accounts only, never in open mode): username,
 * member since, whether you're the instance owner, change password (members; the owner's is ADMIN_PASSWORD) and
 * sign out other devices.
 */
export const AccountModal = ({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) => {
  const [account, setAccount] = useState<AccountInfo | "error" | undefined>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!opened) {
      return;
    }
    let cancelled = false;
    setAccount(undefined);
    fetchAccount().then(
      (a) => !cancelled && setAccount(a),
      () => !cancelled && setAccount("error"),
    );
    return () => {
      cancelled = true;
    };
  }, [opened, attempt]);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Account"
      centered
      radius="xl"
      size={440}
      zIndex={500}
    >
      {account === undefined ? (
        <div className={styles.center} role="status" aria-label="Loading">
          <Loader size="sm" />
        </div>
      ) : account === "error" ? (
        <div className={styles.section}>
          <p className={styles.note}>Couldn't load your account.</p>
          <Group>
            <Button variant="default" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          </Group>
        </div>
      ) : (
        <>
          <div className={styles.header}>
            <UserAvatar id={account.id} name={account.username} size={44} />
            <div className={styles.who}>
              <div className={styles.nameRow}>
                <span className={styles.name}>{account.username}</span>
                {account.platformOwner && (
                  <Badge
                    variant="light"
                    leftSection={<IconShieldCheck size={12} />}
                  >
                    Instance owner
                  </Badge>
                )}
              </div>
              {account.createdAt > 0 && (
                <span className={styles.since}>
                  Member since {formatMemberSince(account.createdAt)}
                </span>
              )}
            </div>
          </div>
          <section className={styles.section} aria-labelledby="acct-password">
            <h3 id="acct-password">Password</h3>
            {account.platformOwner ? (
              <div className={styles.envNote}>
                <IconServerCog size={18} aria-hidden="true" />
                <p className={styles.note}>
                  Your password is set by <code>ADMIN_PASSWORD</code> on the
                  server. Change it there and restart the server to update it.
                </p>
              </div>
            ) : (
              <ChangePasswordForm />
            )}
          </section>
          <section className={styles.section} aria-labelledby="acct-devices">
            <h3 id="acct-devices">Other devices</h3>
            <SignOutOthers />
          </section>
        </>
      )}
    </Modal>
  );
};

type FieldErrors = { current?: string; next?: string; confirm?: string };

const ChangePasswordForm = () => {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const tooShort = `Use at least ${PASSWORD_MIN} characters.`;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!current) {
      setErrors({ current: "Enter your current password." });
      return;
    }
    if (Array.from(next).length < PASSWORD_MIN) {
      setErrors({ next: tooShort });
      return;
    }
    if (next !== confirm) {
      setErrors({ confirm: "The passwords don't match." });
      return;
    }
    setBusy(true);
    setErrors({});
    const outcome = await changePassword(current, next);
    setBusy(false);
    switch (outcome.result) {
      case "ok":
        setCurrent("");
        setNext("");
        setConfirm("");
        toast("Password changed. Your other devices were signed out.", {
          tone: "success",
        });
        break;
      case "invalid_credentials":
        setErrors({ current: "That isn't your current password." });
        break;
      case "invalid_password":
        setErrors({ next: tooShort });
        break;
      case "rate_limited":
        setErrors({
          current: `Too many tries. Wait ${Math.ceil(outcome.retryAfterSec / 60)} min and try again.`,
        });
        break;
      case "platform_owner":
        setErrors({
          current: "Your password is set by ADMIN_PASSWORD on the server.",
        });
        break;
      default:
        toast("Couldn't change your password. Try again.", { tone: "danger" });
    }
  };

  const field = (
    key: keyof FieldErrors,
    label: string,
    value: string,
    set: (v: string) => void,
    autoComplete: string,
    description?: string,
  ) => (
    <PasswordInput
      label={label}
      description={description}
      leftSection={<IconLock size={16} />}
      value={value}
      onChange={(e) => {
        set(e.currentTarget.value);
        setErrors({});
      }}
      error={errors[key]}
      autoComplete={autoComplete}
    />
  );

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
      {field(
        "current",
        "Current password",
        current,
        setCurrent,
        "current-password",
      )}
      {field(
        "next",
        "New password",
        next,
        setNext,
        "new-password",
        `At least ${PASSWORD_MIN} characters`,
      )}
      {field(
        "confirm",
        "Repeat the new password",
        confirm,
        setConfirm,
        "new-password",
      )}
      <Text size="xs" c="var(--wp-text-3)">
        Changing it signs you out on every other device.
      </Text>
      <Group justify="flex-end">
        <Button type="submit" loading={busy}>
          Change password
        </Button>
      </Group>
    </form>
  );
};

const SignOutOthers = () => {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const onConfirm = async () => {
    setBusy(true);
    const ok = await signOutOtherDevices();
    setBusy(false);
    if (ok) {
      setConfirming(false);
      toast("Signed out on every other device.", { tone: "success" });
    } else {
      toast("Couldn't sign out your other devices. Try again.", {
        tone: "danger",
      });
    }
  };

  if (!confirming) {
    return (
      <>
        <p className={styles.note}>
          Signed in somewhere you no longer use? Sign out everywhere except this
          browser.
        </p>
        <Group>
          <Button
            variant="default"
            leftSection={<IconDevices size={16} />}
            onClick={() => setConfirming(true)}
          >
            Sign out other devices
          </Button>
        </Group>
      </>
    );
  }
  return (
    <div className={styles.confirm} role="group" aria-label="Confirm">
      <p className={styles.note}>
        Every other browser and device signed in as you will be signed out, also
        out of rooms they're in right now. This browser stays signed in.
      </p>
      <Group justify="flex-end" gap="sm">
        <Button
          variant="default"
          onClick={() => setConfirming(false)}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button onClick={onConfirm} loading={busy}>
          Sign them out
        </Button>
      </Group>
    </div>
  );
};
