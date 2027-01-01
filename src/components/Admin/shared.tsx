import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Button,
  CopyButton,
  Group,
  Loader,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy } from "@tabler/icons-react";
import { toast } from "../App/ui/toast";
import type { AdminOverview } from "../../utils/admin";
import { Modal } from "../Dialog/Dialog";
import styles from "./Admin.module.css";

/**
 * The overview (headline numbers, room limit, ghost spectate) for every section, `refresh()` to reload everything
 * shown (after a change, the refresh button, R), and `tick`, which moves on every refresh and every poll while the
 * tab is visible (useLoad's live data follows it).
 */
export const AdminContext = createContext<{
  overview: AdminOverview | undefined;
  refresh: () => void;
  tick: number;
}>({ overview: undefined, refresh: () => {}, tick: 0 });

export const useAdmin = () => useContext(AdminContext);

/** A calm, centred "nothing here" line */
export const Empty = ({ children }: { children: React.ReactNode }) => (
  <div className={styles.emptyBox}>{children}</div>
);

/** Toast for a failed action: "Couldn't <what>. Try again." */
export const failed = (what: string) =>
  toast(`Couldn't ${what}. Try again.`, { tone: "danger", id: "admin-error" });

/**
 * Loads data on mount and whenever `key` changes; `reload()` refetches without clearing what's shown. With `live`,
 * it also refetches (quietly) whenever the admin page's tick moves: polling, the refresh button, changes.
 */
export function useLoad<T>(
  load: () => Promise<T>,
  key = "",
  opts: { live?: boolean } = {},
) {
  const { tick } = useContext(AdminContext);
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const result = await loadRef.current();
      if (mine === seq.current) {
        setData(result);
        setError(false);
      }
    } catch (e) {
      console.error(e);
      if (mine === seq.current) {
        setError(true);
      }
    }
  }, []);
  useEffect(() => {
    setData(undefined);
    setError(false);
    void reload();
  }, [key, reload]);
  const live = Boolean(opts.live);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (live) {
      void reload();
    }
  }, [tick, live, reload]);
  return { data, error, reload };
}

/**
 * One panel of a section: a heading row (title, count, actions) and a body that scrolls on its own on wide screens,
 * so the page itself never does.
 */
export const Pane = ({
  title,
  count,
  actions,
  children,
  className,
  bodyClassName,
  label,
}: {
  title: React.ReactNode;
  /** The region's name when the title isn't plain text */
  label?: string;
  count?: number | string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) => (
  <section
    className={`${styles.pane} ${className ?? ""}`}
    aria-label={label ?? (typeof title === "string" ? title : undefined)}
  >
    <header className={styles.paneHead}>
      <h2 className={styles.paneTitle}>
        {title}
        {count !== undefined && (
          <span className={styles.paneCount}>{count}</span>
        )}
      </h2>
      {actions && <div className={styles.paneActions}>{actions}</div>}
    </header>
    <div className={`${styles.paneBody} ${bodyClassName ?? ""}`}>
      {children}
    </div>
  </section>
);

/** Plural helper: "1 room", "3 rooms" */
export const plural = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;

/** Spinner / error with retry while `data` isn't there yet */
export const LoadState = ({
  error,
  onRetry,
}: {
  error: boolean;
  onRetry: () => void;
}) =>
  error ? (
    <Alert
      color="var(--wp-danger)"
      icon={<IconAlertTriangle size={18} />}
      title="Couldn't load this"
    >
      <Button size="compact-sm" variant="light" onClick={onRetry} mt="xs">
        Retry
      </Button>
    </Alert>
  ) : (
    <div className={styles.empty} role="status">
      <Loader size="sm" />
    </div>
  );

/** Shows a freshly made link (invite or password reset) to copy; it's copied right away when possible. */
export const LinkModal = ({
  link,
  title,
  description,
  onClose,
}: {
  link: string | null;
  title: string;
  description: string;
  onClose: () => void;
}) => (
  <Modal
    opened={link !== null}
    onClose={onClose}
    title={title}
    centered
    radius="xl"
    size={460}
    zIndex={500}
  >
    <Text size="sm" c="var(--wp-text-2)" mb="md">
      {description}
    </Text>
    <TextInput
      readOnly
      value={link ?? ""}
      aria-label={title}
      onFocus={(e) => e.currentTarget.select()}
      rightSectionWidth={92}
      rightSection={
        <CopyButton value={link ?? ""}>
          {({ copied, copy }) => (
            <Button
              size="compact-sm"
              variant="light"
              leftSection={
                copied ? <IconCheck size={14} /> : <IconCopy size={14} />
              }
              onClick={copy}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          )}
        </CopyButton>
      }
    />
    <Group justify="flex-end" mt="lg">
      <Button variant="default" onClick={onClose}>
        Done
      </Button>
    </Group>
  </Modal>
);

/** A destructive confirmation in the DeleteRoomModal style */
export const ConfirmModal = ({
  opened,
  title,
  children,
  confirmLabel,
  busy = false,
  danger = true,
  onCancel,
  onConfirm,
}: {
  opened: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  busy?: boolean;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <Modal
    opened={opened}
    onClose={onCancel}
    title={title}
    centered
    radius="xl"
    size={420}
    zIndex={500}
  >
    <Text size="sm" c="var(--wp-text-2)" component="div">
      {children}
    </Text>
    <Group justify="flex-end" mt="lg" gap="sm">
      <Button variant="default" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button
        {...(danger ? { color: "var(--wp-danger)", c: "var(--wp-bg)" } : {})}
        onClick={onConfirm}
        loading={busy}
      >
        {confirmLabel}
      </Button>
    </Group>
  </Modal>
);
