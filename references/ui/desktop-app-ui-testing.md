# Desktop App UI Testing

Native desktop UI automation on macOS, Windows, and Linux, plus the Electron and Tauri hybrids. Read this when the system under test is a native application rather than a web page, or when a hybrid app needs both a web-layer and a native-layer strategy. The web layer files remain the reference for anything rendered in a WebView.

## The Organizing Principle: Automate the Accessibility Tree

Every mature desktop platform already exposes a semantic tree of its UI — the same tree screen readers consume. macOS has the Accessibility (AX) API, Windows has UI Automation (UIA), Linux has AT-SPI2. **That tree is the correct automation surface.** It is the only representation of the UI that is semantic, addressable by stable identity, and maintained by the platform rather than by your test.

The alternatives are the desktop equivalents of CSS-class selectors:

| Approach | Why it fails |
|----------|-------------|
| **Screen coordinates** | Breaks on window position, resolution, DPI scaling, multi-monitor, and any layout change |
| **Image matching** (Sikuli-style) | Breaks on theme, font rendering, antialiasing, OS version, and dark mode. Fails silently by matching the wrong region |
| **OCR of screenshots** | Adds a probabilistic layer; breaks on i18n; slow |
| **Keystroke replay** | Encodes focus order, which changes for non-behavioral reasons |

Coordinates and image matching are legitimate as a *last-resort fallback layer* for surfaces genuinely outside the accessibility tree — a custom canvas renderer, a video pane, an OS-owned dialog on a platform that hides it. They are never the default.

The consequence: **making an app automatable and making it accessible are the same work.** One investment, two payoffs. A team that resists "adding test attributes" often accepts the same change framed as screen-reader support.

> For the equivalent contract on the web, see [selector-schema.md](selector-schema.md).
> For evaluating the accessibility work itself rather than exploiting it, see [../ux-and-usability-testing.md](../ux-and-usability-testing.md), and **web-accessibility** for deep WCAG conformance.

## Making an App Automatable

Assign stable identifiers at the source. These are the direct analogue of `data-cy` — semantic, business-stable, kebab- or dot-namespaced, never derived from position or appearance.

### SwiftUI / AppKit / UIKit

```swift
// SwiftUI — identifier is test-facing; label is user-facing (VoiceOver reads it)
Button("Place Order") { viewModel.submit() }
    .accessibilityIdentifier("place-order")
    .accessibilityLabel("Place order for \(cart.total, format: .currency(code: "USD"))")

List(orders) { order in
    OrderRow(order)
        .accessibilityIdentifier("order-row")
        .accessibilityValue(order.id.uuidString)   // instance identity, queryable
}
```

```swift
// AppKit — same idea on NSView subclasses
button.setAccessibilityIdentifier("place-order")
button.setAccessibilityLabel("Place order")
```

`accessibilityIdentifier` is **not** read aloud by VoiceOver, so it is safe to make it machine-shaped. `accessibilityLabel` is user-facing and must stay natural language. Do not overload one for the other.

### WinUI / WPF / WinForms

```xml
<!-- WPF / WinUI XAML -->
<Button x:Name="PlaceOrderButton"
        AutomationProperties.AutomationId="place-order"
        AutomationProperties.Name="Place order"
        Content="Place Order" />
```

```csharp
// WinForms — AccessibleName is what UIA surfaces; there is no AutomationId property,
// so set the control Name (which UIA exposes as AutomationId for WinForms controls).
placeOrderButton.Name = "place-order";
placeOrderButton.AccessibleName = "Place order";
```

`AutomationId` is the stable machine identity and is not localized. `AutomationProperties.Name` is localized and read by Narrator — query by `AutomationId`, never by `Name`, or your suite breaks on translation.

### GTK and Qt (AT-SPI)

```c
/* GTK 4 — update the accessible label; GTK exposes it over AT-SPI */
gtk_accessible_update_property(GTK_ACCESSIBLE(button),
    GTK_ACCESSIBLE_PROPERTY_LABEL, "place-order", -1);

/* GTK 3 — via the widget's ATK object */
atk_object_set_name(gtk_widget_get_accessible(button), "place-order");
```

```cpp
// Qt — accessible name is the queryable identity for AT-SPI and dogtail
placeOrderButton->setAccessibleName("place-order");
placeOrderButton->setAccessibleDescription("Submits the order");
placeOrderButton->setObjectName("placeOrderButton");  // used by some commercial tools
```

Linux has **no separate identifier slot** — the accessible *name* is both the screen-reader label and the automation handle. That is a real conflict: a machine-shaped name degrades the screen-reader experience, and a natural-language name is localized and therefore unstable. The workable compromise is a natural-language accessible name plus a machine-stable value in the accessible **description** or an application-specific attribute, and querying on role plus description.

### Electron and Tauri

An Electron or Tauri renderer is a web page. **The web selector schema applies unchanged** — `data-cy` / `data-cy-id` on the DOM, and the same command layer. The native layer (menus, tray, notifications, file dialogs, the main process) is separate and needs the platform strategy below.

## macOS

### XCUITest Architecture

XCUITest runs the test code in a **separate process** from the app, communicating through the accessibility subsystem. Consequences that shape every test you write:

- You cannot reach into app internals — no reading a view model, no calling a method. Configuration flows in through launch arguments and environment only.
- Element references are **queries, not handles**. `app.buttons["place-order"]` is a description that resolves at use time; storing one and reusing it after a view change is safe, storing a *resolved* element is not.
- Assertions are on the accessibility tree's view of state, which lags the render by a frame or two — hence the wait model below.

```swift
final class CheckoutUITests: XCTestCase {
    var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments += ["-UITestMode", "1", "-AppleLanguages", "(en)"]
        app.launchEnvironment["API_BASE_URL"] = "http://127.0.0.1:8099"
        app.launchEnvironment["SEED_SCENARIO"] = "checkout-baseline"
        app.launch()
    }

    func testPaysWithSavedCard() throws {
        app.buttons["place-order"].tap()
        let confirmation = app.staticTexts["order-confirmation"]
        XCTAssertTrue(confirmation.waitForExistence(timeout: 10))
        XCTAssertEqual(confirmation.value as? String, "confirmed")
    }
}
```

Launch arguments and environment are the **fixture seam** for a native app: the same role that a gated HTTP test-support endpoint plays for a web app. Point the app at a test backend, name a seed scenario, pin the locale, and disable animations — all before the first frame.

> For the seam design this mirrors, see [fixture-seams.md](fixture-seams.md).

### The Wait Model

XCUITest has **no implicit wait on query resolution**. `app.buttons["x"].tap()` on an element that has not appeared yet fails immediately. The explicit primitives:

| API | Semantics |
|-----|-----------|
| `waitForExistence(timeout:)` | Polls until the element exists in the tree or the timeout elapses; returns `Bool` |
| `XCTNSPredicateExpectation` + `wait(for:timeout:)` | Waits on an arbitrary predicate (`exists == true`, `isHittable == true`, label matches) |
| `element.isHittable` | Exists **and** is reachable by a tap at its center — the check that catches "covered by a sheet" |

`exists` is not `isHittable`. An element behind a modal, scrolled out of the window, or at zero alpha exists. Assert hittability before interacting or you will chase phantom failures.

### Accessibility Inspector Workflow

Xcode ships **Accessibility Inspector** (Xcode → Open Developer Tool). The loop:

1. Point the inspector at the running app; use the target picker to hover an element.
2. Read the element's role, label, identifier, value, and available actions.
3. Missing or unstable identifier → that is the annotation gap; fix it in the app, not the test.
4. Run the inspector's built-in audit to find unlabeled controls — those are simultaneously a11y defects and automation blockers.

Treat the output as an **annotation gap report**, the desktop equivalent of the attribute audit in [agentic-exploration.md](agentic-exploration.md).

### The AX API for Apps You Did Not Build

XCUITest only drives apps you build and sign as part of the test target. To automate a third-party or already-installed app, drop to the **Accessibility API** directly: `AXUIElementCreateApplication(pid)`, then `AXUIElementCopyAttributeValue` / `AXUIElementPerformAction` to walk the tree and act. Wrappers exist in Python (`atomacos` and its ancestors) and Swift.

This path is materially harder: no test-runner integration, no built-in waiting, and the tree of a foreign app is whatever its developers happened to expose. Use it for smoke-testing shipped installers and for driving OS surfaces, not as a primary suite.

### Permissions and TCC

macOS gates accessibility control behind **TCC** (Transparency, Consent, and Control). The AX API requires the *controlling* process to be granted Accessibility permission in System Settings → Privacy & Security → Accessibility. Screen recording for screenshots is a separate grant.

| Situation | Handling |
|-----------|----------|
| XCUITest on a build you own | No TCC grant needed for the app's own tree — the test runner is entitled |
| AX API driving a foreign app | The parent process (terminal, CI agent) needs Accessibility. Grant it once per machine, per binary path |
| CI on ephemeral runners | The grant does not survive a fresh image. Either bake it into a custom runner image, or pre-seed the TCC database on a self-hosted persistent runner |
| App requests camera/contacts/notifications mid-test | Use XCUITest's `addUIInterruptionMonitor` to dismiss, or pre-grant with `resetAuthorizationStatus`/`XCUIApplication` launch state where the API supports it |

TCC changes between macOS versions more than almost any other surface. Pin the runner OS version and treat an OS bump as a suite-affecting change.

## Windows

### UI Automation as the Substrate

**UI Automation (UIA)** is the accessibility and automation framework underneath every Windows automation tool worth using. WinAppDriver, FlaUI, Appium's Windows driver, and Narrator all read the same tree. Understanding UIA directly makes every tool above it legible.

**Control patterns** are UIA's interface model: a control advertises the patterns it supports, and you act through the pattern rather than through synthetic input.

| Pattern | Use for | Typical action |
|---------|---------|---------------|
| `Invoke` | Buttons, menu items — anything with a single unambiguous action | `Invoke()` |
| `Value` | Text boxes, editable combos | `SetValue(s)` / read `Value` |
| `Selection` / `SelectionItem` | Lists, tabs, radio groups | `Select()`, read `IsSelected` |
| `Toggle` | Checkboxes, toggle buttons | `Toggle()`, read `ToggleState` (three-state: On/Off/Indeterminate) |
| `ExpandCollapse` | Tree nodes, dropdowns, disclosure | `Expand()` / `Collapse()` |
| `Scroll` / `ScrollItem` | Scrollable containers | `ScrollIntoView()` |
| `Grid` / `Table` | Data grids | `GetItem(row, col)` |
| `Text` | Rich text, documents | Range-based reads |

Prefer pattern invocation over `Click()`. `Invoke()` does not require the element to be visible, focused, unobscured, or under the mouse — it eliminates an entire class of focus and z-order flake at once. Use synthetic clicks only when you are specifically testing hit-testing behavior.

### Tool Landscape, Honestly

| Tool | What it is | Status | Choose when |
|------|-----------|--------|-------------|
| **WinAppDriver** | Microsoft's WebDriver-protocol server over UIA | Effectively unmaintained; the public repo has seen no substantive release in years | Only if you already depend on it. Do not start here |
| **Appium (`appium-windows-driver`)** | The actively maintained WebDriver path for Windows; wraps WinAppDriver-style UIA access under the Appium ecosystem | Actively maintained | You want WebDriver semantics, a non-.NET test language, or a shared Appium harness across platforms |
| **FlaUI** | A .NET library wrapping UIA2 and UIA3 directly — no server, no protocol | Actively maintained | The codebase is .NET; you want in-process speed and full pattern access |
| **Playwright / Chromium DevTools** | Only for the WebView content inside a hybrid app | — | Electron/Tauri renderers |

FlaUI is the recommendation for a .NET application: fewer moving parts, direct pattern access, and no protocol translation losing UIA semantics.

```csharp
using FlaUI.Core;
using FlaUI.Core.AutomationElements;
using FlaUI.UIA3;

using var automation = new UIA3Automation();
var app = Application.Launch(new ProcessStartInfo("Storefront.exe")
{
    Environment = { ["API_BASE_URL"] = "http://127.0.0.1:8099",
                    ["SEED_SCENARIO"] = "checkout-baseline" }
});
var window = app.GetMainWindow(automation, TimeSpan.FromSeconds(30));

window.FindFirstDescendant(cf => cf.ByAutomationId("place-order"))
      .AsButton()
      .Invoke();

var confirmation = Retry.WhileNull(
    () => window.FindFirstDescendant(cf => cf.ByAutomationId("order-confirmation")),
    TimeSpan.FromSeconds(10)).Result;
Assert.Equal("confirmed", confirmation.AsLabel().Text);
```

Note the `Retry.WhileNull` wrapper: like XCUITest, UIA element lookup does **not** implicitly wait. Every find is a point-in-time query. Wrap finds in a retry helper once, at the harness level, and never write a bare find in a test.

### Windows Hazards

| Hazard | Symptom | Mitigation |
|--------|---------|-----------|
| **High DPI** | Coordinates wrong on scaled displays; elements "not clickable" | Declare per-monitor DPI awareness in the app manifest; pin the runner to 100% scaling; use pattern invocation, not coordinates |
| **Theming / high contrast** | Custom-drawn controls disappear from the tree under a theme change | Do not depend on visual state; assert on UIA properties |
| **Custom-drawn controls** | Whole regions expose as a single opaque element | The app must implement UIA providers for custom controls — an app-side fix, not a test-side one |
| **UIA2 vs UIA3** | Different trees for the same app; legacy WinForms often reads better under UIA2 | FlaUI lets you pick; choose per-app and pin it |
| **Session 0 isolation** | Tests pass interactively, hang as a service | UI tests need an interactive desktop session; never run them from a Windows service |
| **UAC elevation** | Elevated app invisible to a non-elevated test process | Run the test host at the same integrity level as the app |

## Linux

Linux desktop automation is the least mature of the three. Say so to stakeholders before committing to a Linux UI suite; budget for tooling gaps that would be non-issues on macOS or Windows.

### The Stack

| Layer | Component |
|-------|-----------|
| Accessibility bus | **AT-SPI2** over D-Bus |
| Python binding | **dogtail** (also `pyatspi2` directly for finer control) |
| Inspector | **accerciser** — browse the live AT-SPI tree, the analogue of Accessibility Inspector |
| Input injection fallback | **xdotool** (X11), **ydotool** (uinput-level, works under Wayland with permissions), **wtype** (Wayland typing) |

Accessibility must be **enabled** for the tree to exist at all — a common first-day failure where the tree comes back empty:

```bash
gsettings set org.gnome.desktop.interface toolkit-accessibility true
export GTK_MODULES=gail:atk-bridge      # GTK 2/3
export QT_ACCESSIBILITY=1               # Qt
export QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1
```

```python
from dogtail.tree import root
from dogtail.predicate import GenericPredicate
from dogtail.config import config

config.searchShowingOnly = True
config.defaultDelay = 0.2

app = root.application('storefront')
app.child(name='place-order', roleName='push button').click()
confirmation = app.child(name='order-confirmation', roleName='label', retry=True)
assert confirmation.text == 'confirmed'
```

dogtail's `retry=True` is the wait model; it polls with `config.searchBackoffDuration`. There is no rich hittability concept — `showing` and `sensitive` states are what you get.

### Wayland vs X11 — This Changes What Is Possible

| Capability | X11 | Wayland |
|-----------|-----|---------|
| Read the AT-SPI tree | Yes | Yes — AT-SPI is D-Bus, display-server independent |
| Act through AT-SPI actions (`click()` on an accessible) | Yes | Yes |
| Global synthetic input (`xdotool key`, `xdotool click`) | Yes | **No** — deliberately blocked; a client cannot inject into another client |
| Global screenshot | Yes (`import`, `scrot`) | Only via portal / compositor API, usually with a user prompt |
| Move/resize/position windows externally | Yes (`wmctrl`) | Compositor-dependent, mostly no |
| Input injection workaround | — | `ydotool` writing to `/dev/uinput` (needs the daemon and device permissions); or the GNOME RemoteDesktop portal |

**Practical guidance.** Drive everything you can through AT-SPI actions rather than input injection — that path works identically on both. Where injection is genuinely required (drag-and-drop, modifier chords, testing keyboard handling itself), run those tests on **X11 or Xvfb** and accept the divergence, documenting that the injected-input tests do not cover the Wayland session. Adding a `ydotool` daemon with `/dev/uinput` access to CI is workable but is a real privilege grant; scope it to a dedicated runner.

Emerging `libei`/`libeis` is the intended long-term answer for sanctioned input emulation under Wayland; treat it as forward-looking rather than a current dependency.

## Electron and Tauri

### Electron

Playwright drives Electron directly: it launches the app and gives you both the renderer page and a handle for evaluating code in the **main** process.

```ts
import { _electron as electron, expect, test } from '@playwright/test';

test('places an order', async () => {
  const app = await electron.launch({
    args: ['dist/main.js'],
    env: { ...process.env, API_BASE_URL: 'http://127.0.0.1:8099', SEED_SCENARIO: 'checkout-baseline' },
  });
  const page = await app.firstWindow();

  // renderer: identical to any web test — same data-cy contract, same command layer
  await page.locator('[data-cy="place-order"]').click();
  await expect(page.locator('[data-cy="order-confirmation"]')).toHaveAttribute('data-cy-value', 'confirmed');

  // main process: assert on Electron APIs directly
  const isPackaged = await app.evaluate(({ app }) => app.isPackaged);
  expect(isPackaged).toBe(false);
  await app.close();
});
```

**Three-layer strategy for a hybrid app:**

| Layer | How to test | Cost |
|-------|------------|------|
| Renderer UI | Web component tests + the standard command layer | Cheap — the bulk of coverage belongs here |
| Main process logic | **Plain unit tests** in Node against the main-process modules, with `electron` stubbed | Cheapest — no app launch at all |
| IPC boundary | Contract tests over the channel: for each channel, assert the payload shape the renderer sends and the shape the main process returns | Moderate — this is the seam where hybrid apps actually break |
| Native surfaces (menus, tray, file dialogs, notifications) | Platform automation (AX / UIA / AT-SPI) against the running app | Expensive — a handful of smoke tests only |

The IPC boundary deserves explicit contract tests. It is a serialization seam between two independently-refactored codebases with no shared type checking at runtime — exactly the shape that consumer-driven contract testing exists for.

> For the contract-testing mechanics, see [../contract-and-integration-testing.md](../contract-and-integration-testing.md).

### Tauri

Tauri exposes a WebDriver interface through **`tauri-driver`**, which proxies to the platform WebView driver — `WebKitWebDriver` on Linux, Microsoft Edge WebDriver on Windows. **macOS is not supported** by `tauri-driver` because Apple's WebView does not expose an equivalent driver; on macOS, test the frontend in a browser and cover the native shell with XCUITest or AX-API smoke tests.

The Rust command layer (`#[tauri::command]` functions) is ordinary Rust and should be unit-tested as such. Treat the JS↔Rust invoke boundary the same way as Electron IPC: a serialization contract with tests of its own.

## Cross-Platform Harness Design

When the same product ships on two or three desktop platforms, the flow logic is identical and only the identifiers and drivers differ. Put a screen-object layer over per-platform selector maps.

```python
# selectors/checkout.py — one map per platform, one logical name per element
CHECKOUT = {
    "place-order":        {"mac": "place-order", "win": "place-order", "linux": ("push button", "place-order")},
    "order-confirmation": {"mac": "order-confirmation", "win": "order-confirmation",
                           "linux": ("label", "order-confirmation")},
}

class CheckoutScreen:
    def __init__(self, driver):        # driver is a thin per-platform adapter
        self.d = driver

    def place_order(self):
        self.d.invoke(CHECKOUT["place-order"])          # AX action / UIA Invoke / AT-SPI click

    def confirmation_value(self) -> str:
        return self.d.value(CHECKOUT["order-confirmation"], timeout=10)

# tests/test_checkout.py — written once, runs on all three
def test_pays_with_saved_card(checkout: CheckoutScreen):
    checkout.place_order()
    assert checkout.confirmation_value() == "confirmed"
```

The adapter must normalize four things, and only four: **find** (with retry), **invoke**, **set value**, and **read value/state**. Resist widening it — every additional normalized operation is a place where platform semantics diverge and the abstraction starts lying.

| This abstraction pays when | Per-platform suites are cheaper when |
|---------------------------|-------------------------------------|
| The same flows exist on all platforms with the same steps | Platforms diverge in navigation, not just identifiers |
| Identifiers are shared (a shared cross-platform UI framework) | Each platform has a native, idiomatically different UI |
| One team owns all platforms | Separate teams own each platform and each has its own language |
| You have ≥ 3 shared journeys | You have 1–2 smoke tests per platform |

The common mistake is building the abstraction on day one for two flows. Write per-platform first, extract the adapter when the third platform or the fifth shared flow arrives.

## CI for Desktop Tests

| Platform | Options | Constraints |
|----------|---------|------------|
| **macOS** | GitHub-hosted macOS runners; self-hosted Macs; macOS VMs on Apple silicon (Tart, Anka, UTM) | Apple's licensing permits macOS virtualization only on Apple hardware, and limits the number of concurrent VMs per host (commonly cited as 2). Hosted macOS runner minutes are the most expensive tier on every major CI provider. TCC grants do not persist on ephemeral runners |
| **Windows** | GitHub-hosted Windows runners; self-hosted; Azure VMs | Must run in an **interactive desktop session**, not as a service. Autologin plus a scheduled task at logon is the usual pattern for self-hosted. Pin display scaling and resolution |
| **Linux** | Container + **Xvfb**, or a VM with a real session | `Xvfb :99 -screen 0 1920x1080x24` then `DISPLAY=:99`. Xvfb is X11 — Wayland-specific behavior is **not** covered by it. For Wayland coverage you need a real compositor session (`weston --backend=headless-backend.so` or a nested GNOME session), which is materially more setup |

**Environment pinning that is not optional:**

```bash
# Linux container entrypoint
Xvfb :99 -screen 0 1920x1080x24 -dpi 96 &
export DISPLAY=:99 GDK_SCALE=1 GDK_DPI_SCALE=1 QT_SCALE_FACTOR=1
export LANG=en_US.UTF-8 TZ=UTC
gsettings set org.gnome.desktop.interface enable-animations false
```

Resolution, DPI, locale, timezone, theme, and animation state must all be fixed. Each is a source of both direct flake and visual-diff churn.

**Artifacts on failure.** Desktop failures are far harder to reason about from a log than web failures — there is no DOM snapshot to read. Capture, per failing test: a screenshot, a **dump of the accessibility tree at the moment of failure** (the single highest-value artifact — it tells you whether the element was absent, renamed, or merely not hittable), the app log, and ideally a video of the run. XCUITest attaches screenshots automatically via `XCTAttachment`; FlaUI and dogtail need an explicit failure hook.

> For pipeline structure, runner selection, and tiering these expensive suites, see [../ci-test-orchestration.md](../ci-test-orchestration.md), and **devops-engineer** for runner infrastructure and cost.

## Desktop-Specific Flake Sources

These are the causes that do not appear in web suites at all. Each maps onto the flake taxonomy in the parent skill, but the structural fix is platform-specific.

| Source | Signature | Structural fix |
|--------|-----------|---------------|
| **Focus stealing** | A test fails only when another app raises a window; input goes nowhere | Use pattern/action invocation instead of synthetic input; run on a dedicated session with no other apps; disable notifications |
| **App launch latency** | First test of a run fails, rest pass | An explicit `waitForMainWindow` gate at harness level, never a fixed sleep. Warm the app once before the suite |
| **Animation timing** | Element found, then interaction lands on the pre-animation position | Disable animations globally (macOS: reduce-motion; Windows: performance options; GNOME: `enable-animations false`); assert on hittability, not existence |
| **OS-level dialogs** | Sporadic failures with a permission, update, or crash-report dialog on screen | Pre-grant permissions in the runner image; disable OS updates and crash reporters; register an interruption handler (XCUITest `addUIInterruptionMonitor`) as a backstop |
| **Notifications** | A banner covers the element under test | Enable Do Not Disturb / Focus in the runner image |
| **Multi-monitor** | Coordinates land on the wrong display; window opens off-screen | Single display in CI; never use absolute coordinates; assert the window is on-screen at launch |
| **Keyboard layout** | Typed text is garbled; modifier chords do nothing | Pin the layout in the runner image; prefer `SetValue` over typing where the test is not about typing |
| **Screen lock / screensaver** | Long runs fail partway with everything invisible | Disable lock and sleep in the runner image; `caffeinate` on macOS |
| **Stale accessibility tree** | Element exists in the tree after it was removed on screen | Re-query rather than caching resolved elements; add a settle assertion after navigation |

> For the general flake taxonomy and quarantine policy, see [../flaky-tests-and-determinism.md](../flaky-tests-and-determinism.md).
> For reproducing and minimizing a specific desktop failure, see [../test-debugging-and-triage.md](../test-debugging-and-triage.md).

## What to Test at the Desktop UI Layer

The same discipline as web, with a steeper cost curve — a desktop UI test is typically slower than a web E2E test and its infrastructure is more fragile.

| Test at the desktop UI layer | Test below it |
|-----------------------------|--------------|
| The app launches, the main window appears, and the primary journey completes | Business rules and calculations — unit tests in the app's language |
| Native surfaces with no other coverage: menus, tray, global shortcuts, file dialogs, drag-and-drop from the OS | View-model and presentation logic — unit tests against the view model |
| Multi-window and document lifecycle | Validation, formatting, i18n string selection |
| Platform integration that only exists at runtime: notifications, deep links, URL schemes, auto-update | Network and persistence — integration tests against the repository layer |
| Installer/packaged-build smoke: signed, notarized, launches on a clean machine | Anything reachable through a public API of the app's own modules |

Five to ten desktop journeys per platform is a healthy budget. If you are adding a desktop UI test to cover a business rule, the missing thing is a testable seam in the app, not another UI test.

## Platform Summary

| Platform | Primary driver | Inspector | CI story | Maturity |
|----------|---------------|-----------|----------|----------|
| **macOS** | XCUITest (own apps); AX API (foreign apps) | Accessibility Inspector (Xcode) | Hosted or self-hosted Macs; expensive; TCC grants don't survive ephemeral runners | High for own apps; moderate for foreign |
| **Windows** | FlaUI (.NET); Appium Windows driver (other languages) | Accessibility Insights for Windows; `inspect.exe` (Windows SDK) | Straightforward, but requires an interactive session | High |
| **Linux/X11** | dogtail over AT-SPI2; `xdotool` fallback | accerciser | Container + Xvfb; cheapest of the three | Moderate |
| **Linux/Wayland** | dogtail over AT-SPI2 (actions only) | accerciser | Needs a real compositor; input injection restricted | Low |
| **Electron** | Playwright Electron (renderer + main) | Chrome DevTools; platform inspector for native chrome | Same as web CI, plus a display server | High |
| **Tauri** | `tauri-driver` (Linux, Windows only) | Platform WebView inspector | Linux and Windows only; no macOS support | Low–moderate |
