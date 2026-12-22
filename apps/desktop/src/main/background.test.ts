import { describe, expect, it } from 'vitest';
import {
  createBackground,
  QUIT_WAIT_MS,
  SESSION_END_WAIT_MS,
  trayModel,
  type BackgroundPorts,
  type Platform,
  type ScheduleGlance,
  type TrayModel,
  type WindowState,
} from './background';

const NINE = '2026-12-23T09:00:00.000Z';
const TEN = '2026-12-24T10:00:00.000Z';

/** Electron, faked: one window, a tray, dialogs that answer as told, and a clock moved by hand. */
function setUp(platform: Platform, options: { startedInBackground?: boolean } = {}) {
  const world = {
    glance: { waiting: [], missed: 0 } as ScheduleGlance,
    sending: false,
    window: 'none' as WindowState,
    tray: null as TrayModel | null,
    explained: false,
    told: [] as string[],
    quitAnswer: 'keep' as 'keep' | 'quit',
    sendingAnswer: 'keep' as 'stop' | 'keep',
    asked: [] as string[],
    quits: 0,
    stops: 0,
    stoppedFor: [] as string[],
    now: 0,
    timers: [] as (() => void)[],
    /** What Electron does when the last window closes: quit, except on macOS. */
    closedForReal: 0,
  };
  const ports: BackgroundPorts = {
    platform,
    startedInBackground: options.startedInBackground ?? false,
    glance: () => Promise.resolve(structuredClone(world.glance)),
    isSending: () => world.sending,
    stopAll: (why) => {
      world.stops += 1;
      world.stoppedFor.push(why);
    },
    window: {
      state: () => world.window,
      open: () => {
        world.window = 'shown';
      },
      prepareHidden: () => {
        world.window = 'hidden';
      },
      hide: () => {
        world.window = 'hidden';
      },
      minimise: () => {
        world.window = 'minimised';
      },
      close: () => {
        world.window = 'none';
        world.closedForReal += 1;
      },
    },
    tray: {
      show: (model) => {
        world.tray = model;
      },
      remove: () => {
        world.tray = null;
      },
    },
    explained: {
      get: () => Promise.resolve(world.explained),
      set: () => {
        world.explained = true;
        return Promise.resolve();
      },
    },
    tellStaysOpen: (next, where) => {
      world.told.push(`${where}: ${next}`);
    },
    ask: {
      quitWithSchedules: (count, next) => {
        world.asked.push(`schedules ${String(count)} ${next}`);
        return world.quitAnswer;
      },
      quitWhileSending: (scheduled) => {
        world.asked.push(`sending ${String(scheduled)}`);
        return world.sendingAnswer;
      },
    },
    quit: () => {
      world.quits += 1;
    },
    formatWhen: (iso) => `<${iso.slice(5, 16)}>`,
    every: (_ms, run) => {
      world.timers.push(run);
      return () => {
        world.timers = world.timers.filter((timer) => timer !== run);
      };
    },
    now: () => world.now,
  };
  const background = createBackground(ports);
  const tick = (ms: number) => {
    world.now += ms;
    for (const timer of [...world.timers]) timer();
  };
  return { world, ports, background, tick };
}

const ALL: Platform[] = ['win32', 'darwin', 'linux'];

describe('what the tray says', () => {
  const when = (iso: string) => iso.slice(11, 16);

  it('has nothing to say with nothing scheduled', () => {
    expect(trayModel({ waiting: [], missed: 0 }, when)).toBeNull();
  });

  it('names the next send, and counts the others', () => {
    expect(trayModel({ waiting: [NINE], missed: 0 }, when)).toEqual({
      tooltip: 'Postloom: next send 09:00',
      lines: ['Next send: 09:00'],
    });
    expect(trayModel({ waiting: [NINE, TEN, TEN], missed: 0 }, when)?.lines).toEqual([
      'Next send: 09:00',
      '2 more scheduled',
    ]);
  });

  it('says when a missed send waits for an answer', () => {
    expect(trayModel({ waiting: [], missed: 1 }, when)).toEqual({
      tooltip: 'Postloom: a missed send needs your answer',
      lines: ['1 missed send needs your answer'],
    });
    expect(trayModel({ waiting: [NINE], missed: 2 }, when)?.lines).toEqual([
      'Next send: 09:00',
      '2 missed sends need your answer',
    ]);
  });
});

describe.each(ALL)('closing the window on %s', (platform) => {
  it('closes as before when nothing is scheduled: no tray, no message', async () => {
    const { world, background } = setUp(platform);
    await background.start();
    expect(world.window).toBe('shown');
    expect(world.tray).toBeNull();

    expect(await background.windowClosing()).toBe('close');
    expect(world.window).toBe('shown'); // the caller closes it, as Electron always did
    expect(world.told).toEqual([]);
    expect(world.tray).toBeNull();
    expect(world.quits).toBe(0);
  });

  it('closes as before when a send is only missed: it will not start by itself', async () => {
    const { world, background } = setUp(platform);
    world.glance = { waiting: [], missed: 1 };
    await background.start();
    expect(await background.windowClosing()).toBe('close');
    expect(world.told).toEqual([]);
  });

  it('keeps running with something scheduled, and says so the first time only', async () => {
    const { world, background } = setUp(platform);
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    expect(world.tray?.lines).toEqual(['Next send: <12-23T09:00>']);

    expect(await background.windowClosing()).toBe('stay');
    expect(world.window).toBe(platform === 'linux' ? 'minimised' : 'hidden');
    expect(world.told).toEqual([
      `${platform === 'linux' ? 'minimised' : platform === 'darwin' ? 'menuBar' : 'tray'}: <12-23T09:00>`,
    ]);
    expect(world.quits).toBe(0);

    background.open();
    expect(world.window).toBe('shown');
    expect(await background.windowClosing()).toBe('stay');
    expect(world.told).toHaveLength(1);
  });

  it('notices a schedule made a moment before the window is closed', async () => {
    const { world, background } = setUp(platform);
    await background.start();
    world.glance = { waiting: [NINE], missed: 0 };
    expect(await background.windowClosing()).toBe('stay');
    expect(world.tray).not.toBeNull();
  });
});

describe('when the last schedule is gone', () => {
  it.each(['win32', 'darwin'] as const)(
    'closes the hidden window for real on %s, which ends as closing always did',
    async (platform) => {
      const { world, background } = setUp(platform);
      world.glance = { waiting: [NINE], missed: 0 };
      await background.start();
      await background.windowClosing();

      // The send started: it is no longer scheduled, but emails are going out.
      world.glance = { waiting: [], missed: 0 };
      world.sending = true;
      await background.refresh();
      expect(world.window).toBe('hidden');
      expect(world.tray).toBeNull();

      world.sending = false;
      await background.refresh();
      expect(world.closedForReal).toBe(1);
      expect(world.tray).toBeNull();
    },
  );

  it('leaves a minimised window alone on Linux', async () => {
    const { world, background } = setUp('linux');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    await background.windowClosing();
    world.glance = { waiting: [], missed: 0 };
    await background.refresh();
    expect(world.window).toBe('minimised');
    expect(world.closedForReal).toBe(0);
    expect(world.quits).toBe(0);
  });

  it('leaves the Linux window alone even when the display reports it as hidden', async () => {
    // Without a window manager a minimised window can read as not visible.
    const { world, background } = setUp('linux');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    await background.windowClosing();
    world.window = 'hidden';
    world.glance = { waiting: [], missed: 0 };
    await background.refresh();
    expect(world.window).toBe('hidden');
    expect(world.closedForReal).toBe(0);
    expect(world.quits).toBe(0);
  });

  it('keeps the tray while a missed send still needs an answer', async () => {
    const { world, background } = setUp('win32');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    await background.windowClosing();
    world.glance = { waiting: [], missed: 1 };
    await background.refresh();
    expect(world.window).toBe('hidden');
    expect(world.tray?.lines).toEqual(['1 missed send needs your answer']);
    expect(world.closedForReal).toBe(0);
  });

  it('does nothing to a window the person has open', async () => {
    const { world, background } = setUp('win32');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    await background.windowClosing();
    background.open();
    world.glance = { waiting: [], missed: 0 };
    await background.refresh();
    expect(world.window).toBe('shown');
    expect(world.quits).toBe(0);
    // Hidden by something else afterwards: still not ours to close.
    world.window = 'hidden';
    await background.refresh();
    expect(world.closedForReal).toBe(0);
  });

  it('runs looks one after another, never two at once', async () => {
    const { world, background } = setUp('win32');
    await background.start();
    world.glance = { waiting: [NINE], missed: 0 };
    const first = background.refresh();
    const second = background.refresh();
    expect(second).toBe(first);
    await first;
    expect(world.tray).not.toBeNull();
  });
});

describe.each(ALL)('started at sign-in on %s', (platform) => {
  it('quits at once with nothing scheduled, without ever opening a window', async () => {
    const { world, background } = setUp(platform, { startedInBackground: true });
    expect(await background.start()).toBe(false);
    expect(world.quits).toBe(1);
    expect(world.window).toBe('none');
    expect(world.tray).toBeNull();
  });

  it('waits out of sight with something scheduled, then quits when it is done', async () => {
    const { world, background } = setUp(platform, { startedInBackground: true });
    world.glance = { waiting: [NINE], missed: 0 };
    expect(await background.start()).toBe(true);
    // Windows keeps an unseen window so it hears when the session ends.
    expect(world.window).toBe(platform === 'win32' ? 'hidden' : 'none');
    expect(world.tray?.tooltip).toBe('Postloom: next send <12-23T09:00>');
    expect(world.told).toEqual([]);

    world.glance = { waiting: [], missed: 0 };
    world.sending = true;
    await background.refresh();
    expect(world.quits + world.closedForReal).toBe(0);
    world.sending = false;
    await background.refresh();
    expect(platform === 'win32' ? world.closedForReal : world.quits).toBe(1);
  });

  it('stays, with the tray, when a send was missed while the computer was off', async () => {
    const { world, background } = setUp(platform, { startedInBackground: true });
    world.glance = { waiting: [], missed: 1 };
    expect(await background.start()).toBe(true);
    expect(world.tray?.lines).toEqual(['1 missed send needs your answer']);
    expect(world.quits).toBe(0);
  });

  it('shows the window when Postloom is opened again', async () => {
    const { world, background } = setUp(platform, { startedInBackground: true });
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    background.open();
    expect(world.window).toBe('shown');
    world.glance = { waiting: [], missed: 0 };
    await background.refresh();
    expect(world.quits).toBe(0);
  });
});

describe('quitting', () => {
  it('just quits with nothing scheduled and nothing sending', async () => {
    const { world, background } = setUp('win32');
    await background.start();
    expect(background.beforeQuit()).toBe(true);
    expect(world.asked).toEqual([]);
  });

  it('asks first with something scheduled, and stays when told to keep running', async () => {
    const { world, background } = setUp('darwin');
    world.glance = { waiting: [NINE, TEN], missed: 1 };
    await background.start();
    expect(background.beforeQuit()).toBe(false);
    expect(world.asked).toEqual(['schedules 2 <12-23T09:00>']);
    // Asked again the next time.
    expect(background.beforeQuit()).toBe(false);
    expect(world.asked).toHaveLength(2);
  });

  it('quits when the person says so, and does not ask twice on the way out', async () => {
    const { world, background } = setUp('linux');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    world.quitAnswer = 'quit';
    expect(background.beforeQuit()).toBe(true);
    expect(background.beforeQuit()).toBe(true);
    expect(world.asked).toHaveLength(1);
  });

  it('does not ask about a send that is only missed', async () => {
    const { world, background } = setUp('win32');
    world.glance = { waiting: [], missed: 2 };
    await background.start();
    expect(background.beforeQuit()).toBe(true);
    expect(world.asked).toEqual([]);
  });

  it('keeps sending when the person chooses that', async () => {
    const { world, background, tick } = setUp('win32');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    world.sending = true;
    expect(background.beforeQuit()).toBe(false);
    expect(world.asked).toEqual(['sending 1']);
    expect(world.stops).toBe(0);
    tick(QUIT_WAIT_MS * 2);
    expect(world.quits).toBe(0);
  });

  it('stops after the current email, then quits', async () => {
    const { world, background, tick } = setUp('win32');
    await background.start();
    world.sending = true;
    world.sendingAnswer = 'stop';
    expect(background.beforeQuit()).toBe(false);
    expect(world.stops).toBe(1);
    tick(200);
    expect(world.quits).toBe(0);
    world.sending = false;
    tick(200);
    expect(world.quits).toBe(1);
    expect(world.timers).toEqual([]);
    // That quit goes through without another question.
    expect(background.beforeQuit()).toBe(true);
    expect(world.asked).toEqual(['sending 0']);
  });

  it('gives up waiting for an email that never finishes', async () => {
    const { world, background, tick } = setUp('win32');
    await background.start();
    world.sending = true;
    world.sendingAnswer = 'stop';
    background.beforeQuit();
    tick(QUIT_WAIT_MS - 1);
    expect(world.quits).toBe(0);
    tick(1);
    expect(world.quits).toBe(1);
  });
});

describe('the session ending (shutdown, sign-out, a Store update)', () => {
  it('stops sending when Windows asks, without refusing or quitting yet', async () => {
    const { world, background } = setUp('win32');
    await background.start();
    world.sending = true;
    background.sessionMayEnd();
    expect(world.stops).toBe(1);
    expect(world.quits).toBe(0);
  });

  it('finishes the current email, then leaves without asking anything', async () => {
    const { world, background, tick } = setUp('win32');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    world.sending = true;
    background.sessionEnds();
    expect(world.stops).toBe(1);
    expect(world.quits).toBe(0);
    world.sending = false;
    tick(200);
    expect(world.quits).toBe(1);
    expect(background.beforeQuit()).toBe(true);
    expect(world.asked).toEqual([]);
  });

  it('leaves at once when nothing is being sent, schedules or not', async () => {
    const { world, background } = setUp('darwin');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    background.sessionEnds();
    expect(world.quits).toBe(1);
    expect(background.beforeQuit()).toBe(true);
    expect(world.asked).toEqual([]);
  });

  it('does not outstay the time Windows allows', async () => {
    const { world, background, tick } = setUp('win32');
    await background.start();
    world.sending = true;
    background.sessionEnds();
    background.sessionEnds(); // told twice: still one wait
    expect(world.timers).toHaveLength(1);
    tick(SESSION_END_WAIT_MS);
    expect(world.quits).toBe(1);
  });
});

describe('a send that is starting while Postloom decides whether to stay', () => {
  it.each(ALL)(
    '%s: stays when started at sign-in and the only send just began',
    async (platform) => {
      const { world, background } = setUp(platform, { startedInBackground: true });
      world.sending = true;
      expect(await background.start()).toBe(true);
      expect(world.quits).toBe(0);
      // Done, with nothing else scheduled: it leaves, as it would have.
      world.sending = false;
      await background.refresh();
      expect(world.quits + world.closedForReal).toBe(1);
    },
  );

  it('stays when a send ends and is set to carry on while the schedules are read', async () => {
    const { world, ports, background } = setUp('win32');
    await background.start();
    world.glance = { waiting: [NINE], missed: 0 };
    expect(await background.windowClosing()).toBe('stay');
    // Read too early to see the new time; by the time it is read, sending is over.
    world.sending = true;
    ports.glance = () => {
      world.sending = false;
      return Promise.resolve({ waiting: [], missed: 0 });
    };
    await background.refresh();
    expect(world.closedForReal).toBe(0);
  });

  it('lets nothing start once quitting is agreed, and only for now when Windows just asks', async () => {
    const { world, background } = setUp('win32');
    world.glance = { waiting: [NINE], missed: 0 };
    await background.start();
    background.sessionMayEnd();
    world.quitAnswer = 'quit';
    expect(background.beforeQuit()).toBe(true);
    background.sessionEnds();
    expect(world.stoppedFor).toEqual(['mayClose', 'closing', 'closing']);
  });
});
