import { useState } from "react";
import { Button } from "@mantine/core";
import {
  BACKUP_STALE_MS,
  fetchHealth,
  formatAgo,
  formatBytes,
  formatDate,
  formatUptime,
  testIntegration,
  type HealthInfo,
  type IntegrationInfo,
  type IntegrationTestResult,
} from "../../utils/admin";
import { LoadState, Pane, plural, useLoad } from "./shared";
import styles from "./Admin.module.css";

/** Memory use above this share of the limit gets a warning */
const MEMORY_WARN = 0.85;

export type BackupState = "none" | "missing" | "stale" | "ok";

/** none = no backups folder (not the compose stack), missing = folder but no backup, stale = the newest is old */
export function backupState(
  b: HealthInfo["backups"],
  now = Date.now(),
): BackupState {
  if (!b.present) {
    return "none";
  }
  if (b.newestAt === null) {
    return "missing";
  }
  return now - b.newestAt > BACKUP_STALE_MS ? "stale" : "ok";
}

const testDetail = (r: IntegrationTestResult) =>
  r.ok
    ? `Works · ${r.ms} ms${r.detail ? ` · ${r.detail}` : ""}`
    : r.detail === "timeout"
      ? "No answer in 10 s"
      : r.detail === "not_configured"
        ? "Not set up"
        : "Didn't work";

/** Process, memory, rooms, database, backups and integrations, each a card */
export const ServerTab = () => {
  const health = useLoad(fetchHealth, "", { live: true });
  const h = health.data;
  const now = Date.now();
  if (!h) {
    return (
      <div className={styles.split} data-layout="server">
        <Pane title="Server">
          <LoadState error={health.error} onRetry={health.reload} />
        </Pane>
      </div>
    );
  }
  const memLimit = h.memory.limitBytes;
  const memShare = memLimit ? h.memory.rssBytes / memLimit : null;
  const backups = backupState(h.backups, now);
  return (
    <div className={styles.split} data-layout="server">
      <Pane title="Server" bodyClassName={styles.cards}>
        <Card title="Process">
          <Fact label="Version" value={h.version ?? "unknown"} />
          <Fact label="Node.js" value={h.node} />
          <Fact label="Up for" value={formatUptime(h.uptimeSec)} />
          <Fact label="Started" value={formatDate(h.startedAt, now)} />
        </Card>
        <Card title="Memory" warn={memShare !== null && memShare > MEMORY_WARN}>
          <div className={styles.bigNumber}>
            {formatBytes(h.memory.rssBytes)}
            {memLimit && (
              <span className={styles.muted}> of {formatBytes(memLimit)}</span>
            )}
          </div>
          {memShare !== null && (
            <div
              className={styles.meter}
              data-warn={memShare > MEMORY_WARN || undefined}
              role="meter"
              aria-label="Memory use"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(memShare * 100)}
            >
              <span style={{ width: `${Math.min(100, memShare * 100)}%` }} />
            </div>
          )}
          <Fact
            label="JavaScript heap"
            value={formatBytes(h.memory.heapUsedBytes)}
          />
          {!memLimit && (
            <p className={styles.hint}>No container memory limit found.</p>
          )}
        </Card>
        <Card title="Rooms">
          <Fact label="In memory now" value={String(h.rooms.loaded)} />
          <Fact label="Saved" value={String(h.rooms.stored)} />
          <Fact label="Pinned" value={String(h.rooms.pinned)} />
        </Card>
        <Card title="Database">
          <div className={styles.bigNumber}>
            {formatBytes(h.database.sizeBytes)}
          </div>
          {h.database.walBytes !== null && (
            <Fact
              label="Write-ahead log"
              value={formatBytes(h.database.walBytes)}
            />
          )}
        </Card>
        <Card
          title="Backups"
          warn={backups === "stale" || backups === "missing"}
        >
          {backups === "none" ? (
            <p className={styles.note}>
              No backups folder. The compose stack&apos;s backup service writes
              a copy every night into <code>data/backups</code>.
            </p>
          ) : backups === "missing" ? (
            <p className={styles.note} data-warn>
              No backup yet. Check that the backup service is running.
            </p>
          ) : (
            <>
              <div
                className={styles.bigNumber}
                data-warn={backups === "stale" || undefined}
              >
                {formatAgo(h.backups.newestAt, now)}
              </div>
              <Fact
                label="Kept"
                value={plural(h.backups.count, "copy", "copies")}
              />
              {h.backups.newestBytes !== null && (
                <Fact
                  label="Newest"
                  value={formatBytes(h.backups.newestBytes)}
                />
              )}
              {backups === "stale" && (
                <p className={styles.note} data-warn>
                  The newest backup is more than 2 days old. Check the backup
                  service.
                </p>
              )}
            </>
          )}
        </Card>
        <Card title="Integrations" wide>
          <ul className={styles.integrations}>
            {h.integrations.map((i) => (
              <IntegrationRow key={i.id} integration={i} />
            ))}
          </ul>
        </Card>
      </Pane>
    </div>
  );
};

const Card = ({
  title,
  children,
  warn = false,
  wide = false,
}: {
  title: string;
  children: React.ReactNode;
  warn?: boolean;
  wide?: boolean;
}) => (
  <section
    className={styles.card}
    data-warn={warn || undefined}
    data-wide={wide || undefined}
    aria-label={title}
  >
    <h3 className={styles.cardTitle}>{title}</h3>
    {children}
  </section>
);

const Fact = ({ label, value }: { label: string; value: string }) => (
  <div className={styles.fact}>
    <span>{label}</span>
    <strong>{value}</strong>
  </div>
);

/** Configured or not, a fixed detail, and a live check */
const IntegrationRow = ({
  integration: i,
}: {
  integration: IntegrationInfo;
}) => {
  const [result, setResult] = useState<IntegrationTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      setResult(await testIntegration(i.id));
    } catch {
      setResult({ ok: false, ms: 0, detail: "failed" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className={styles.integration}>
      <span
        className={styles.statusDot}
        data-on={i.configured || undefined}
        aria-hidden="true"
      />
      <span className={styles.rowMain}>
        <span className={styles.name}>{i.label}</span>
        <span className={styles.meta}>
          {i.configured ? "On" : "Off"}
          {i.detail ? ` · ${i.detail}` : ""}
        </span>
      </span>
      {result && (
        <span
          className={styles.testResult}
          data-ok={result.ok || undefined}
          role="status"
        >
          {testDetail(result)}
        </span>
      )}
      {i.testable && (
        <Button
          size="compact-sm"
          variant="default"
          loading={busy}
          onClick={run}
          aria-label={`Test ${i.label}`}
        >
          Test
        </Button>
      )}
    </li>
  );
};
