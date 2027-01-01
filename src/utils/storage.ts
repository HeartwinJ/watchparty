// This device's localStorage for things the app can't do without (who we are, our name, the local settings). Storage
// can be blocked or full: then values last as long as the page.
const page = new Map<string, string>();

export const deviceStorage = {
  getItem(key: string): string | null {
    // One that couldn't be saved is newer than what storage still has
    const unsaved = page.get(key);
    if (unsaved !== undefined) {
      return unsaved;
    }
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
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
