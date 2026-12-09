# Mobile UX verification

Captured from the running game in headless Chrome with touch emulation.
The opening cinematic was skipped using the existing development inspection
handle. These are browser checks, not measurements on a physical phone.

- `before-portrait.png`, `before-landscape.png`: original desktop HUD at phone sizes.
- `after-portrait.png`: 390 × 844, thumb controls and compact digital HUD.
- `after-landscape.png`: 844 × 390, landscape layout.
- `after-small-phone.png`: 320 × 568, controls fit and portrait camera lifts the car above them.
- `after-walking.png`: actual exit from the car with walking controls.
- `after-menu.png`: secondary actions and radio presets.
- `after-desktop.png`: 1440 × 900, original analog HUD and keyboard controls.
- `speed-220-panel.png`: numeric HUD fixture at 220 km/h, gear 6; layout verification only.
- `checks.json`: successful interaction and bounding-box checks.

Checked independent fingers, throttle ramp/release, pointer cancellation, brake
priority, map/menu input blocking, controls for all five movement modes and
the swimming label, desktop keyboard controls, and three-digit speeds at all
three phone viewport sizes. No mobile runtime errors were observed.

The touch input enters the same vehicle physics as the keyboard, preserving
surface, water, weather, bounds, and collision handling. Vehicle changes,
reset, loss of focus, hidden pages, and rotation clear held input. On touch,
braking overrides acceleration; simultaneous-pedal burnouts remain a keyboard
interaction. NPCs and parked vehicles retain their existing behaviour.

Validation: `npm run build` and `git diff --check` passed.

## Loading and opening-crossing regression

The subsequent `intro-*` captures and `intro-checks.json` cover the full opening
without skipping the cinematic. Touch steering, gas, and brake remain visible
above the letterbox bars while the rest of the HUD waits. The hint follows the
real crossing state: closed, barriers lifting, then open. Holding the on-screen
gas after the barriers open moves the car through the crossing and reveals the
complete HUD. Pedal release clears throttle; the hint disappears after the intro.

`loading-portrait.png` and `loading-desktop.png` show the revised loading copy,
animated activity indicator, and progress bar. Model requests were delayed briefly
to capture loading. The startup regression also checked landscape and 320px layouts.
