# Installing Postloom

Once it's installed, the [user guide](user-guide.md) walks you through
connecting your email, making a template and your first send.

Download Postloom from the [Releases page](https://github.com/RavindraDave/postloom/releases).
Pick the file for your computer:

| Your computer | Download |
|---|---|
| Windows | `Postloom-…-win-x64.exe` (or, later, the Microsoft Store version) |
| Mac with Apple silicon (M1 or newer) | `Postloom-…-mac-arm64.dmg` |
| Mac with an Intel processor | `Postloom-…-mac-x64.dmg` |
| Linux (Ubuntu, Debian) | `Postloom-…-linux-amd64.deb` |
| Linux (other) | `Postloom-…-linux-x86_64.AppImage` |

Not sure which Mac you have? Open the Apple menu → **About This Mac**. "Chip:
Apple M…" means Apple silicon; "Processor: Intel" means Intel.

## Why your computer asks before opening it

Apple and Microsoft show a warning for apps that aren't signed with a paid
developer certificate. Postloom's downloads here aren't (the Microsoft Store
version is signed by Microsoft). The app is the same; the warning only means
your computer can't check who made it. Confirm once, and it opens normally
from then on.

## Mac

1. Open the `.dmg` file and drag **Postloom** into **Applications**.
2. Open Postloom from Applications. Your Mac says it can't check Postloom and
   won't open it. Click **Done** (not "Move to Bin").
3. Open **System Settings → Privacy & Security**. Scroll down to the message
   about Postloom and click **Open Anyway**. Enter your Mac password if asked.
4. Click **Open Anyway** once more. Postloom opens, and your Mac remembers the
   choice.

**"Postloom wants to use your confidential information stored in 'Postloom
Safe Storage'".** The first time Postloom saves or uses your email password,
your Mac asks for your Mac login password. Postloom keeps your email password
encrypted, and the key is kept in your Mac's Keychain. Enter your Mac password
and click **Always Allow** ("Allow" only lasts until Postloom closes). Your Mac
asks once more after each Postloom update, because the downloaded app isn't
signed with an Apple developer certificate (see above).

If there is no message about Postloom in Privacy & Security, try opening
Postloom again: the **Open Anyway** button only appears for about an hour after
your Mac blocks it, and then goes away.

Updating: when a new version is out, Postloom tells you. Download it and drag
it into Applications again, replacing the old one. Your templates, lists and
settings are kept.

## Windows

1. Open the `.exe` file.
2. If Windows shows **"Windows protected your PC"**, click **More info**, then
   **Run anyway**.
3. Postloom installs for you only (no administrator password needed) and
   opens.

## Linux

- `.deb`: open it with your software installer, or run
  `sudo apt install ./Postloom-…-linux-amd64.deb`.
- `.AppImage`: make it runnable (right-click → Properties → Permissions →
  "Allow executing file as program", or `chmod +x Postloom-….AppImage`), then
  open it.

## Scheduled sends: keeping Postloom running

A scheduled send goes out only while the computer is on and awake and Postloom
is running. Nothing is installed that runs without Postloom: there is no
service and no hidden helper. Two things make that easier.

**Closing the window.** While something is scheduled, closing Postloom's
window does not stop it. The first time, Postloom tells you so.

| Your computer | What closing the window does while something is scheduled | How to stop Postloom |
|---|---|---|
| Windows | The window goes away; Postloom's icon stays in the notification area, near the clock (it may be under the **^** arrow). | Right-click the icon → **Quit Postloom** |
| Mac | The window goes away; Postloom's icon stays in the menu bar at the top. | Click the icon → **Quit Postloom**, or press Cmd+Q |
| Linux | The window is minimised, because not every desktop shows tray icons. Where yours does, the icon is there too. | Open the window and press Ctrl+Q, or use the icon |

The icon's menu shows when the next send is due, **Open Postloom** and **Quit
Postloom**. Quitting while something is scheduled asks first, because scheduled
sends don't go out while Postloom is closed. With nothing scheduled, closing
the window works as it always did, and there is no icon. (On Linux, an icon
that was shown stays until Postloom closes, and says nothing is scheduled.)

Once the last scheduled send has gone out and no window is open, Postloom
closes by itself.

**Opening Postloom when you sign in.** Off unless you switch it on, in
**Settings → Sending → Open Postloom when I sign in to this computer**.
Postloom then starts out of sight when you sign in, and closes again within
seconds if nothing is scheduled. You can switch it off in the same place at
any time. The switch shows what your computer says now, so a change made in
the computer's own settings shows up there too.

| Your computer | What switching it on does | Where else you can see or change it |
|---|---|---|
| Windows (downloaded `.exe`) | Adds one entry for your user account to the programs Windows starts at sign-in. No administrator rights are needed. | Task Manager → **Startup apps** |
| Windows (Microsoft Store) | Postloom can't switch this on for a Store app, and can't see whether it is on. The button in Settings opens Windows Settings → **Apps → Startup**: switch **Postloom** on there. Postloom is listed after you have opened it once. | Windows Settings → Apps → Startup |
| Mac | Adds Postloom to your login items. If macOS wants to check with you first, Postloom says so and opens the right page. | System Settings → **General → Login Items** |
| Linux | Writes one small file, `~/.config/autostart/postloom.desktop`, which your desktop reads at sign-in. Switching it off deletes the file. | Your desktop's "Startup applications" settings |

### Known limits

- **Asleep or switched off means nothing is sent.** Postloom never wakes the
  computer. A send whose time passed asks you before going out late.
- **Microsoft Store version:** started at sign-in, it opens its window (the
  other versions start out of sight). When the Store updates Postloom it
  closes it; Postloom finishes the email it is sending and stops, and is not
  started again until you open it or sign in.
- **Mac:** after you install a new version, macOS may drop Postloom from your
  login items, and it asks once more for "Postloom Safe Storage" access
  (see above). Postloom adds itself to the login items again the next time
  you open it, if you had switched that on. The first time a new version
  starts with something scheduled, it reads a saved password while you are
  there; if it can't, nothing scheduled starts by itself and Postloom tells
  you. So after an update, open Postloom once.
- **Linux, AppImage:** the sign-in file points at the AppImage where it is. If
  you move the file, open Postloom once from its new place and it corrects
  the sign-in file. Without a tray on your desktop (plain GNOME, for example),
  Postloom started at sign-in has no icon: open Postloom from your
  applications to see it.
- **Not yet tried on a real machine** (it is tested by Postloom's own checks
  only as far as they can go): starting at sign-in on a Mac with the
  downloaded version; the Store version's entry under Apps → Startup; the
  Store closing Postloom for an update while it is sending; tray icons on
  each Linux desktop. If one of these does not work for you, open Postloom
  yourself before a scheduled time and please tell us.

## Checking a download (optional)

Each download has a `.sha256` file next to it. To check a file arrived intact:

- Mac and Linux: `shasum -a 256 Postloom-…` (or `sha256sum Postloom-…`)
- Windows (PowerShell): `Get-FileHash Postloom-….exe`

The long code printed should match the one in the `.sha256` file.
