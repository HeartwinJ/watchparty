// This device's localStorage for things the app can't do without (who we are, our name, the local settings). Storage
// can be blocked or full: then values last as long as the page.
const page = new Map<string, string>();

export const deviceStorage = {
  getItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key) ?? page.get(key) ?? null;
    } catch {
      return page.get(key) ?? null;
    }
  },
  setItem(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
      page.delete(key);
    } catch {
      page.set(key, value);
    }
  },
};
