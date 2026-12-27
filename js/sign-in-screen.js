// The picture behind the sign-in form. Signing in itself is in auth.js.
import { appFor } from "./apps.js";
import { drawSky } from "./wallpaper.js";
document.getElementById("brandIcon").innerHTML = appFor("flight").icon();
const wallpaper = document.getElementById("wallpaper");
drawSky(wallpaper); wallpaper.classList.add("ready");
