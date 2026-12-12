/** Reading window.localStorage itself can throw. Keep unsaved values for this page. */
export class BrowserStorage {
  private fallback = new Map<string, string>();
  persistent = true;

  getItem(key: string): string | null {
    if (this.fallback.has(key)) return this.fallback.get(key)!;
    try {
      return localStorage.getItem(key);
    } catch {
      this.persistent = false;
      return null;
    }
  }

  setItem(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
      this.fallback.delete(key);
    } catch {
      this.persistent = false;
      this.fallback.set(key, value);
    }
  }

  removeItem(key: string): void {
    // Keep the legacy lap on disk if migrating it failed.
    if (!this.persistent) return;
    try {
      localStorage.removeItem(key);
    } catch {
      this.persistent = false;
    }
  }
}

export const storage = new BrowserStorage();
