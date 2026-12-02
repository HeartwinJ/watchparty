import { useEffect, useState } from "react";
import { Tabs } from "@mantine/core";
import { IconChartBar, IconDoor, IconUsers } from "@tabler/icons-react";
import { AppBar } from "../AppBar/AppBar";
import { UsersTab } from "./UsersTab";
import { RoomsTab } from "./RoomsTab";
import { UsageTab } from "./UsageTab";
import styles from "./Admin.module.css";

/** The platform owner's admin page: accounts and invites, rooms, usage */
export const Admin = () => {
  const [tab, setTab] = useState<string | null>("users");
  useEffect(() => {
    document.title = "Admin · WatchParty";
  }, []);
  return (
    <div className={styles.page}>
      <AppBar />
      <main className={styles.admin}>
        <h1>Admin</h1>
        <Tabs value={tab} onChange={setTab} keepMounted={false}>
          <Tabs.List>
            <Tabs.Tab value="users" leftSection={<IconUsers size={16} />}>
              Users
            </Tabs.Tab>
            <Tabs.Tab value="rooms" leftSection={<IconDoor size={16} />}>
              Rooms
            </Tabs.Tab>
            <Tabs.Tab value="usage" leftSection={<IconChartBar size={16} />}>
              Usage
            </Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="users">
            <UsersTab />
          </Tabs.Panel>
          <Tabs.Panel value="rooms">
            <RoomsTab />
          </Tabs.Panel>
          <Tabs.Panel value="usage">
            <UsageTab />
          </Tabs.Panel>
        </Tabs>
      </main>
    </div>
  );
};

export default Admin;
