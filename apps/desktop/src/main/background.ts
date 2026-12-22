/**
 * Staying open for scheduled sends (ADR 0009 §7 and §9): what closing the
 * window, quitting, the tray and the end of a Windows session do.
 *
 * Everything from Electron comes in through `BackgroundPorts`, so the rules
 * can be tested for each system without it. There is no service and no second
 * process: this is the app itself, with its window hidden.
 */

export type Platform = 'win32' | 'darwin' | 'linux';

/** What is scheduled right now, read from the database. */
export interface ScheduleGlance {
  /** Sends that start by themselves, soonest first (ISO moments). */
  waiting: string[];
  /** Sends whose time passed unnoticed: they wait for the person's answer. */
  missed: number;
}

/** What the tray or menu-bar item shows. Its menu always ends with Open and Quit. */
export interface TrayModel {
  tooltip: string;
  /** Plain lines above "Open Postloom": the next send, how many more, anything missed. */
  lines: string[];
}

export type WindowState = 'none' | 'hidden' | 'minimised' | 'shown';

export interface BackgroundPorts {
  platform: Platform;
  /** Started by the computer at sign-in (`--background`): no window is opened. */
  startedInBackground: boolean;
  glance(): Promise<ScheduleGlance>;
  /** Whether emails are going out, or a send is being got ready or finished off. */
  isSending(): boolean;
  /**
   * Stops every running send after its current email, as Stop does, and lets
   * no other start: for good when `closing`, for a minute when it `mayClose`.
   */
  stopAll(why: 'closing' | 'mayClose'): void;
  window: {
    state(): WindowState;
    /** Shows the window, making it first if there is none. */
    open(): void;
    /** Makes the window without showing it (Windows needs one to hear that the session is ending). */
    prepareHidden(): void;
    hide(): void;
    minimise(): void;
    /** Closes the window for real, as closing did before there were schedules. */
    close(): void;
  };
  tray: { show(model: TrayModel): void; remove(): void };
  /** Whether the "still running" message was shown before. */
  explained: { get(): Promise<boolean>; set(): Promise<void> };
  /** The first-time message that Postloom is still running. */
  tellStaysOpen(next: string, where: 'tray' | 'menuBar' | 'minimised'): void;
  ask: {
    /** "2 sends are scheduled…": keep running, or quit anyway. */
    quitWithSchedules(count: number, next: string): 'keep' | 'quit';
    /** "Emails are still being sent…": stop and quit, or keep sending. */
    quitWhileSending(scheduled: number): 'stop' | 'keep';
  };
  /** Quits the app the ordinary way (asks again through `beforeQuit`). */
  quit(): void;
  /** A moment as the person reads it, e.g. "Tue 23 Dec, 09:00". */
  formatWhen(iso: string): string;
  /** Calls `run` again and again; returns how to stop. */
  every(ms: number, run: () => void): () => void;
  now(): number;
}

/** How long quitting waits for the current email before giving up. */
export const QUIT_WAIT_MS = 60_000;
/** Windows gives a closing app about 30 seconds; leave a margin. */
export const SESSION_END_WAIT_MS = 20_000;

const plural = (count: number, one: string, many: string) =>
  `${String(count)} ${count === 1 ? one : many}`;

/** What the tray says for what is scheduled; null when it has nothing to say. */
export function trayModel(
  glance: ScheduleGlance,
  formatWhen: (iso: string) => string,
): TrayModel | null {
  const [next] = glance.waiting;
  if (next === undefined && glance.missed === 0) return null;
  const lines: string[] = [];
  if (next !== undefined) {
    lines.push(`Next send: ${formatWhen(next)}`);
    if (glance.waiting.length > 1) {
      lines.push(`${String(glance.waiting.length - 1)} more scheduled`);
    }
  }
  if (glance.missed > 0) {
    lines.push(`${plural(glance.missed, 'missed send needs', 'missed sends need')} your answer`);
  }
  const tooltip =
    next === undefined
      ? 'Postloom: a missed send needs your answer'
      : `Postloom: next send ${formatWhen(next)}`;
  return { tooltip, lines };
}

export function createBackground(ports: BackgroundPorts) {
  let latest: ScheduleGlance = { waiting: [], missed: 0 };
  /** No window is showing because of schedules (closed while scheduled, or started at sign-in). */
  let inBackground = false;
  let quitConfirmed = false;
  let sessionEnding = false;
  let stopWaiting: (() => void) | null = null;
  let looking: Promise<void> | null = null;
  let lookAgain = false;

  const keepsAlive = (glance: ScheduleGlance) => glance.waiting.length > 0 || glance.missed > 0;

  /** Quits once nothing is being sent any more, or after `limit` at the latest. */
  function quitWhenSendsStop(limit: number) {
    if (stopWaiting) return;
    const started = ports.now();
    const done = () => {
      if (ports.isSending() && ports.now() - started < limit) return false;
      stopWaiting?.();
      stopWaiting = null;
      ports.quit();
      return true;
    };
    if (ports.isSending()) stopWaiting = ports.every(200, done);
    else ports.quit();
  }

  async function look(): Promise<void> {
    // Asked before and after reading: a send may start, or end and be set to
    // carry on tomorrow, while the schedules are being read.
    const wasSending = ports.isSending();
    latest = await ports.glance();
    const model = trayModel(latest, (iso) => ports.formatWhen(iso));
    if (model) ports.tray.show(model);
    else ports.tray.remove();
    // Nothing left to wait for: stop lingering, so updates can install.
    if (keepsAlive(latest) || wasSending || ports.isSending() || !inBackground) return;
    const state = ports.window.state();
    // Linux only ever minimises. A window that reads as hidden there (a display
    // without a window manager, or one not shown yet) is still the person's.
    if (state === 'hidden' && ports.platform !== 'linux') {
      inBackground = false;
      // The window was only hidden: close it now, which ends as closing always did.
      ports.window.close();
    } else if (state === 'none') {
      inBackground = false;
      ports.quit();
    }
  }

  const takeLookAgain = () => {
    const again = lookAgain;
    lookAgain = false;
    return again;
  };

  /** Reads what is scheduled and brings the tray up to date. Looks never overlap. */
  function refresh(): Promise<void> {
    if (looking) {
      lookAgain = true;
      return looking;
    }
    looking = (async () => {
      try {
        await look();
        // Asked again meanwhile: what was read may already be out of date.
        while (takeLookAgain()) await look();
      } finally {
        looking = null;
      }
    })();
    return looking;
  }

  return {
    refresh,

    /**
     * At start-up, once the database is open. Returns false when Postloom was
     * started at sign-in and has nothing to wait for: it quits straight away.
     */
    async start(): Promise<boolean> {
      // The scheduler is already looking: the only send may have just started.
      const wasSending = ports.isSending();
      latest = await ports.glance();
      if (!ports.startedInBackground) {
        ports.window.open();
      } else if (!keepsAlive(latest) && !wasSending && !ports.isSending()) {
        ports.quit();
        return false;
      } else {
        inBackground = true;
        if (ports.platform === 'win32') ports.window.prepareHidden();
      }
      await refresh();
      return true;
    },

    /** "Open Postloom" from the tray, a second launch, or a click on the Dock icon. */
    open() {
      inBackground = false;
      ports.window.open();
    },

    /**
     * The person closed the window. With something scheduled it is hidden
     * (minimised on Linux, where a tray icon can't be relied on) and Postloom
     * keeps running; otherwise `close` says to close it as before.
     */
    async windowClosing(): Promise<'stay' | 'close'> {
      latest = await ports.glance();
      const [next] = latest.waiting;
      if (next === undefined) {
        void refresh();
        return 'close';
      }
      const minimise = ports.platform === 'linux';
      if (minimise) ports.window.minimise();
      else ports.window.hide();
      inBackground = true;
      await refresh();
      if (!(await ports.explained.get())) {
        await ports.explained.set();
        ports.tellStaysOpen(
          ports.formatWhen(next),
          minimise ? 'minimised' : ports.platform === 'darwin' ? 'menuBar' : 'tray',
        );
      }
      return 'stay';
    },

    /**
     * Quit was asked for (tray, Ctrl+Q, Cmd+Q, the last window closing).
     * Returns true to let it happen. Goes by the last look at the schedules,
     * because this question has to be answered at once.
     */
    beforeQuit(): boolean {
      if (sessionEnding || quitConfirmed) return true;
      if (ports.isSending()) {
        if (ports.ask.quitWhileSending(latest.waiting.length) === 'keep') return false;
        quitConfirmed = true;
        ports.stopAll('closing');
        quitWhenSendsStop(QUIT_WAIT_MS);
        return false;
      }
      const [next] = latest.waiting;
      if (next === undefined) return true;
      if (ports.ask.quitWithSchedules(latest.waiting.length, ports.formatWhen(next)) === 'keep') {
        return false;
      }
      quitConfirmed = true;
      // Nothing scheduled may start between this answer and the end.
      ports.stopAll('closing');
      return true;
    },

    /**
     * Windows asks whether the session may end (shutdown, sign-out, or the
     * Store closing the app to update it). Never refused: sending stops after
     * the current email, as Stop does.
     */
    sessionMayEnd() {
      ports.stopAll('mayClose');
    },

    /**
     * The session is ending (Windows), or the computer is shutting down
     * (macOS, Linux). Nothing is asked; Postloom leaves as soon as the current
     * email has gone. What is scheduled stays in the database.
     */
    sessionEnds() {
      sessionEnding = true;
      ports.stopAll('closing');
      quitWhenSendsStop(SESSION_END_WAIT_MS);
    },
  };
}

export type Background = ReturnType<typeof createBackground>;
