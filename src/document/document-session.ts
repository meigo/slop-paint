/** Per workspace. A pending open can be superseded without invalidating saves
 * or clipboard reads until a new document actually takes its place. */
export class DocumentSession {
  private generation = 0;
  private request = 0;
  private busy = false;
  private target: FileSystemFileHandle | null = null;
  private original: FileSystemFileHandle | null = null;

  private readonly onBusyChange: (busy: boolean) => void;

  constructor(onBusyChange: (busy: boolean) => void = () => {}) {
    this.onBusyChange = onBusyChange;
  }

  get replacing() {
    return this.busy;
  }
  get file() {
    return this.target;
  }
  get protectedSource() {
    return this.original;
  }

  track() {
    const doc = this.generation;
    return () => doc === this.generation;
  }

  beginOpen() {
    const request = ++this.request;
    const sameDocument = this.track();
    return () => request === this.request && sameDocument();
  }

  replace(handle: FileSystemFileHandle | null = null, protect = false) {
    this.generation++;
    this.target = protect ? null : handle;
    this.original = protect ? handle : null;
  }

  savedAs(handle: FileSystemFileHandle) {
    this.original = null;
    this.target = handle;
  }

  async preserveOutgoing(save: () => Promise<void>) {
    if (this.busy) throw new Error("another document change is in progress");
    this.busy = true;
    try {
      this.onBusyChange(true);
      await save();
    } finally {
      this.busy = false;
      this.onBusyChange(false);
    }
  }
}
