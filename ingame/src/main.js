// Registers Flight EFB with the tablet of MSFS 2024. The tablet offers window.EFB_API and the framework
// window.msfssdk; an app is any object with the members below (IApp and AppView in Microsoft's API).
import "./polyfill.js";
import { createTablet } from "./tablet.js";

const BASE = "coui://html_ui/efb_ui/efb_apps/FlightEFB";
const VERSION = __VERSION__; // filled in by the build
const BOOT_WARM = 1, SLEEP = 0; // AppBootMode.WARM: loaded in the background. AppSuspendMode.SLEEP: kept when closed.
let tablet = null;

/** The link and the landing recorder also run while another app is open, so they do not depend on the view. */
function start() {
  if (tablet) return tablet;
  tablet = createTablet({ version: VERSION, base: BASE });
  return tablet;
}
let failed = 0;
/** Called by the tablet for every picture it draws, and only while this app is the open one. */
function draw() { try { tablet.frame(); failed = 0; } catch (e) { if (failed++ < 3) console.error("Flight EFB", e); } }

function register() {
  const sdk = window.msfssdk, efb = window.EFB_API;
  if (!sdk || !efb || typeof efb.use !== "function") return false;
  const { DisplayComponent, FSComponent, Subject } = sdk;

  class FlightEfbView extends DisplayComponent {
    constructor(props) { super(props); this.box = FSComponent.createRef(); }
    render() { return FSComponent.buildComponent("div", { ref: this.box, class: "flight-efb-app" }); }
    onAfterRender(node) { super.onAfterRender(node); this.box.instance.appendChild(start().root); tablet.fit(); }
    onOpen() { tablet.setVisible(true); }
    onResume() { tablet.setVisible(true); }
    onPause() { tablet.setVisible(false); }
    onClose() { tablet.setVisible(false); }
    onUpdate() { draw(); }
    routeGamepadInteractionEvent() {}
    handlePageKeyAction() {}
  }
  class FlightEfbApp {
    constructor() { this.available = Subject.create(true); this.BootMode = BOOT_WARM; this.SuspendMode = SLEEP; this.isReady = false; this.favoriteIndex = -1; }
    get name() { return "Flight EFB"; }
    get internalName() { return "FlightEFB"; }
    get icon() { return `${BASE}/assets/app-icon.svg`; }
    get compatibleAircraftModels() { return undefined; } // every aircraft
    async _install(props) {
      this.bus = props.bus; this.unitsSettingsManager = props.unitsSettingManager; this.efbSettingsManager = props.efbSettingsManager; this.notificationManager = props.notificationManager; this.onboardingManager = props.onboardingManager; this.options = props.options;
      if (typeof props.favoriteIndex === "number") this.favoriteIndex = props.favoriteIndex;
      await this.install(props);
      this.isReady = true;
      if (window.Coherent) window.Coherent.trigger("EFB_APP_INSTALLED", this.name, this.internalName);
    }
    async install() {
      const quietly = promise => Promise.resolve(promise).catch(e => console.warn("Flight EFB", e));
      // The PC writes the port and key for the link into link.js. Without it the default port is tried.
      await Promise.all([quietly(efb.loadCss(`${BASE}/FlightEFB.css`)), quietly(efb.loadJs(`${BASE}/link.js`))]);
      start();
    }
    render() { return FSComponent.buildComponent(FlightEfbView, { bus: this.bus }); }
  }
  efb.use(FlightEfbApp);
  return true;
}
let tries = 0;
(function wait() { if (!register() && tries++ < 300) setTimeout(wait, 100); })();
