import {
  native,
  permissionOpen,
  permissionRequest,
  permissionStatus,
  type SystemPermissions,
} from '@maxelle/desktop-platform';

/** Follows the permissions of the operating system while they are on the screen. */
export class Permissions {
  state: SystemPermissions = { platform: '', permissions: [] };
  #changed: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #asked = new Set<string>();
  constructor(changed: () => void) {
    this.#changed = changed;
  }

  async refresh(): Promise<void> {
    if (!native) return;
    const next = await permissionStatus();
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    this.#changed();
  }

  /** The person answers in system settings, and nothing tells the app when. */
  rendered(root: ParentNode): void {
    clearTimeout(this.#timer);
    if (!native || !root.querySelector('.access-list')) return;
    void this.refresh().catch(() => {});
    this.#timer = setTimeout(() => this.rendered(root), 2000);
  }

  /** The system asks only once. After that its settings are the only way. */
  async allow(kind: string): Promise<void> {
    if (this.#asked.has(kind)) await permissionOpen(kind);
    else {
      this.#asked.add(kind);
      await permissionRequest(kind);
    }
    await this.refresh();
  }
  open = (kind: string): Promise<void> => permissionOpen(kind);
  granted(kind: string): boolean {
    const found = this.state.permissions.find((entry) => entry.id === kind);
    return !found || found.state === 'granted';
  }
}
