import { lazy, Suspense } from "react";
import { Loader } from "@mantine/core";
import { useAuth } from "../AuthGate/AuthGate";
import { NotFound } from "../StatusPage/NotFound";
import { StatusPage, statusStyles } from "../StatusPage/StatusPage";

// Only the platform owner ever loads the admin page's code
const Admin = lazy(() => import("./Admin"));

/** /admin: the admin page for the platform owner, a plain "not found" for everyone else */
export const AdminRoute = () => {
  const { user } = useAuth();
  if (!user?.platformOwner) {
    return <NotFound />;
  }
  return (
    <Suspense
      fallback={
        <StatusPage>
          <div className={statusStyles.center} role="status">
            <Loader size="sm" />
          </div>
        </StatusPage>
      }
    >
      <Admin />
    </Suspense>
  );
};
