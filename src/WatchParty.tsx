import { App } from "./components/App/App";
import { Home } from "./components/Home/Home";
import { cssVariablesResolver, theme } from "./theme/theme";
import { Notifications } from "@mantine/notifications";
import { Create } from "./components/Create/Create";
import { AuthGate } from "./components/AuthGate/AuthGate";
import { MantineProvider } from "@mantine/core";
import { NotFound } from "./components/StatusPage/NotFound";
import { AdminRoute } from "./components/Admin/AdminRoute";
import { ErrorBoundary } from "./components/ErrorBoundary/ErrorBoundary";
import { useRoute, type Route } from "./router";
import { PwaPrompts } from "./pwa/PwaPrompts";

const Page = ({ route }: { route: Route }) => {
  switch (route.name) {
    case "home":
      return <Home />;
    case "create":
      return <Create />;
    case "watch":
      return <App key={route.roomId} urlRoomId={route.roomId} />;
    case "invite":
    case "reset":
      // AuthGate shows these pages itself (they're open to everyone)
      return null;
    case "admin":
      return <AdminRoute />;
    case "notFound":
      return <NotFound />;
  }
};

// Keyed by the route, so navigating away from a crashed page renders the new one
const Routes = () => {
  const route = useRoute();
  return (
    <ErrorBoundary key={route.name === "watch" ? route.roomId : route.name}>
      <Page route={route} />
    </ErrorBoundary>
  );
};

/** The whole app: the page for the URL, behind the login */
export const WatchParty = () => {
  return (
    <MantineProvider
      theme={theme}
      forceColorScheme="dark"
      cssVariablesResolver={cssVariablesResolver}
    >
      <Notifications position="top-center" limit={3} zIndex={500} />
      <AuthGate>
        <Routes />
        <PwaPrompts />
      </AuthGate>
    </MantineProvider>
  );
};
