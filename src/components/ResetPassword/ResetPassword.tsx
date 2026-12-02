import { useEffect, useState } from "react";
import { Button, Loader, PasswordInput } from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconLock } from "@tabler/icons-react";
import {
  fetchResetLink,
  redeemResetLink,
  type ResetLinkState,
} from "../../utils/admin";
import { PASSWORD_MIN } from "../../utils/auth";
import { navigate } from "../../router";
import { StatusPage, statusStyles } from "../StatusPage/StatusPage";


const brokenLink: Record<
  Exclude<ResetLinkState, "valid"> | "rate_limited" | "error",
  string
> = {
  not_found: "This link doesn't work. Ask for a new one.",
  used: "This link was already used. Ask for a new one if you need it.",
  expired: "This link has expired. Ask for a new one.",
  rate_limited: "Too many tries. Wait a few minutes and reload the page.",
  error: "Couldn't reach the server. Check your connection and reload.",
};

/** /reset/:token: sets a new password from a single-use link the platform owner made. Public (no login). */
export const ResetPassword = ({ token }: { token: string }) => {
  const [status, setStatus] = useState<
    | { kind: "loading" }
    | { kind: "valid"; username: string }
    | { kind: "broken"; reason: keyof typeof brokenLink }
    | { kind: "done" }
  >({ kind: "loading" });
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchResetLink(token).then(
      (info) => {
        if (cancelled) {
          return;
        }
        if (info.state === "valid") {
          setStatus({ kind: "valid", username: info.username ?? "" });
        } else {
          setStatus({ kind: "broken", reason: info.state });
        }
      },
      () => !cancelled && setStatus({ kind: "broken", reason: "error" }),
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (Array.from(password).length < PASSWORD_MIN) {
      setError(`Use at least ${PASSWORD_MIN} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const result = await redeemResetLink(token, password);
    setSubmitting(false);
    if (result === "ok") {
      setStatus({ kind: "done" });
    } else if (result === "invalid_password") {
      setError(`Use at least ${PASSWORD_MIN} characters.`);
    } else if (result === "invalid_link" || result === "rate_limited") {
      setStatus({
        kind: "broken",
        reason: result === "invalid_link" ? "not_found" : "rate_limited",
      });
    } else {
      setError(brokenLink.error);
    }
  };

  switch (status.kind) {
    case "loading":
      return (
        <StatusPage>
          <div className={statusStyles.center} role="status">
            <Loader size="sm" />
          </div>
        </StatusPage>
      );
    case "broken":
      return (
        <StatusPage
          icon={<IconAlertTriangle size={22} color="var(--wp-danger)" />}
          title="Can't reset the password"
        >
          <p className={statusStyles.text}>{brokenLink[status.reason]}</p>
        </StatusPage>
      );
    case "done":
      return (
        <StatusPage
          icon={<IconCheck size={22} color="var(--wp-success)" />}
          title="Password changed"
          actions={<Button onClick={() => navigate("/")}>Log in</Button>}
        >
          <p className={statusStyles.text}>
            You were logged out everywhere. Log in with your new password.
          </p>
        </StatusPage>
      );
    case "valid":
      return (
        <StatusPage glow brand>
          <h1 className={statusStyles.title}>New password</h1>
          <p className={statusStyles.text}>
            Choose a new password for <b>{status.username}</b>.
          </p>
          <form
            onSubmit={onSubmit}
            noValidate
            style={{ display: "grid", gap: "var(--wp-sp-3)" }}
          >
            <PasswordInput
              label="New password"
              size="md"
              leftSection={<IconLock size={16} />}
              value={password}
              onChange={(e) => {
                setPassword(e.currentTarget.value);
                setError(null);
              }}
              autoFocus
              autoComplete="new-password"
            />
            <PasswordInput
              label="Repeat it"
              size="md"
              leftSection={<IconLock size={16} />}
              value={confirm}
              onChange={(e) => {
                setConfirm(e.currentTarget.value);
                setError(null);
              }}
              error={error}
              autoComplete="new-password"
            />
            <Button
              type="submit"
              size="md"
              fullWidth
              loading={submitting}
              disabled={!password || !confirm}
            >
              Set password
            </Button>
          </form>
        </StatusPage>
      );
  }
};
