import React, { useEffect, useState } from "react";
import { Button, Loader, PasswordInput, TextInput } from "@mantine/core";
import {
  IconAlertTriangle,
  IconLinkOff,
  IconLock,
  IconUser,
} from "@tabler/icons-react";
import {
  PASSWORD_MIN,
  USERNAME_RE,
  acceptInvite,
  checkInvite,
  type InviteAcceptResult,
  type InviteCheck,
} from "../../utils/auth";
import { navigate } from "../../router";
import { StatusPage, statusStyles } from "../StatusPage/StatusPage";
import styles from "./AuthGate.module.css";

const deadLinks: Record<
  Exclude<InviteCheck, "valid" | "error">,
  { title: string; text: string }
> = {
  used: {
    title: "This invite was already used",
    text: "Each invite link creates one account. Ask for a new one, or log in if it was yours.",
  },
  expired: {
    title: "This invite has expired",
    text: "Invite links work for 7 days. Ask for a new one.",
  },
  not_found: {
    title: "This invite doesn't work",
    text: "Check the link, or ask for a new one.",
  },
};

/** Client-side checks, before asking the server (it checks again) */
export function validateSignup(
  username: string,
  password: string,
): { username?: string; password?: string } {
  const errors: { username?: string; password?: string } = {};
  if (!USERNAME_RE.test(username.trim())) {
    errors.username =
      "3–32 characters: letters, digits, dots, dashes and underscores.";
  }
  if (Array.from(password).length < PASSWORD_MIN) {
    errors.password = `At least ${PASSWORD_MIN} characters.`;
  }
  return errors;
}

/**
 * /invite/:token: someone the platform owner invited picks a username and password. Creating the account signs it
 * in (`onDone`). Used, expired or unknown links get a clear dead-end card.
 */
export const InvitePage = ({
  token,
  onDone,
}: {
  token: string;
  onDone: () => void;
}) => {
  const [status, setStatus] = useState<InviteCheck | "checking">("checking");
  const [retry, setRetry] = useState(0);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{
    username?: string;
    password?: string;
    form?: string;
  }>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    checkInvite(token).then((s) => !cancelled && setStatus(s));
    return () => {
      cancelled = true;
    };
  }, [token, retry]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) {
      return;
    }
    const found = validateSignup(username, password);
    setErrors(found);
    if (found.username || found.password) {
      return;
    }
    setSubmitting(true);
    const result: InviteAcceptResult = await acceptInvite(
      token,
      username.trim(),
      password,
    );
    setSubmitting(false);
    switch (result) {
      case "ok":
        onDone();
        return;
      case "username_taken":
        setErrors({ username: "That username is taken. Try another one." });
        return;
      case "invalid_username":
        setErrors({ username: validateSignup("", password).username });
        return;
      case "invalid_password":
        setErrors({ password: `At least ${PASSWORD_MIN} characters.` });
        return;
      case "used":
      case "expired":
      case "not_found":
        setStatus(result);
        return;
      case "rate_limited":
        setErrors({ form: "Too many attempts. Try again in a few minutes." });
        return;
      default:
        setErrors({
          form: "Couldn't create the account. Check your connection and try again.",
        });
    }
  };

  if (status === "checking") {
    return (
      <StatusPage>
        <div className={statusStyles.center} role="status">
          <Loader size="sm" />
          Checking the invite…
        </div>
      </StatusPage>
    );
  }
  if (status === "error") {
    return (
      <StatusPage
        icon={<IconAlertTriangle size={22} color="var(--wp-danger)" />}
        title="Couldn't reach the server"
        actions={
          <Button
            onClick={() => {
              setStatus("checking");
              setRetry((r) => r + 1);
            }}
          >
            Retry
          </Button>
        }
      >
        <p className={statusStyles.text}>
          Check your connection and try again.
        </p>
      </StatusPage>
    );
  }
  if (status !== "valid") {
    const dead = deadLinks[status];
    return (
      <StatusPage
        icon={<IconLinkOff size={22} />}
        title={dead.title}
        actions={
          <Button variant="default" onClick={() => navigate("/")}>
            Log in
          </Button>
        }
      >
        <p className={statusStyles.text}>{dead.text}</p>
      </StatusPage>
    );
  }

  return (
    <StatusPage glow brand>
      <h1 className={statusStyles.title}>You're invited</h1>
      <p className={statusStyles.text}>
        Pick a username and a password to create your account.
      </p>
      <form className={styles.form} onSubmit={onSubmit} noValidate>
        <TextInput
          label="Username"
          placeholder="e.g. sam"
          size="md"
          leftSection={<IconUser size={16} />}
          value={username}
          onChange={(e) => {
            setUsername(e.currentTarget.value);
            setErrors((x) => ({ ...x, username: undefined, form: undefined }));
          }}
          error={errors.username}
          maxLength={32}
          autoFocus
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
        />
        <PasswordInput
          label="Password"
          placeholder={`At least ${PASSWORD_MIN} characters`}
          size="md"
          leftSection={<IconLock size={16} />}
          value={password}
          onChange={(e) => {
            setPassword(e.currentTarget.value);
            setErrors((x) => ({ ...x, password: undefined, form: undefined }));
          }}
          error={errors.password}
          autoComplete="new-password"
          visibilityToggleButtonProps={{
            "aria-label": "Show or hide password",
            tabIndex: 0,
          }}
        />
        {errors.form && (
          <div className={styles.alert} role="alert">
            <IconAlertTriangle
              size={18}
              className={styles.alertIcon}
              aria-hidden="true"
            />
            <div>{errors.form}</div>
          </div>
        )}
        <Button
          type="submit"
          size="md"
          fullWidth
          loading={submitting}
          disabled={!username.trim() || !password}
        >
          Create account
        </Button>
      </form>
    </StatusPage>
  );
};
