import { createClient } from "./vendor/supabase.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./auth-config.js";

const configured = SUPABASE_URL.startsWith("https://") && !SUPABASE_URL.includes("YOUR_PROJECT_ID") && !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const $ = id => document.getElementById(id);
let mode = "login";
function message(text,error=false){const el=$("message");el.textContent=text;el.classList.toggle("error",error);el.style.display="block"}
function setMode(next){mode=next;$("heading").textContent=mode==="signup"?"Create your account":"Welcome back";$("desc").textContent=mode==="signup"?"Register to create your FLIGHTDECK pilot profile.":"Sign in to access your FLIGHTDECK profile and sync.";$("nameField").hidden=mode!=="signup";$("fullName").required=mode==="signup";$("password").autocomplete=mode==="signup"?"new-password":"current-password";$("submitBtn").textContent=mode==="signup"?"Create account":"Sign in";$("switchText").textContent=mode==="signup"?"Already registered?":"New to FLIGHTDECK?";$("switchBtn").textContent=mode==="signup"?"Sign in":"Create account";$("forgotBtn").style.display=mode==="signup"?"none":"block";$("message").style.display="none"}
function ready(){if(!supabase){message("Authentication isn't configured. Check auth-config.js.",true);return false}return true}
function oauthRedirect(){return window.flightdeckBuildInfo ? "flightdeck://auth/callback" : location.origin+location.pathname}
async function oauth(provider){
  if(!ready())return;
  // The desktop app signs in through the system browser and returns by flightdeck:// link.
  const desktop=!!window.flightdeckBuildInfo;
  const {data,error}=await supabase.auth.signInWithOAuth({provider,options:{redirectTo:oauthRedirect(),skipBrowserRedirect:desktop}});
  if(error)message(error.message,true);
  else if(desktop&&data?.url){window.open(data.url);message("Finish signing in in your browser.")}
}
async function handleOAuthCallback(rawUrl){
  if(!ready())return;
  try {
    const callback=new URL(rawUrl);
    const errorDescription=callback.searchParams.get("error_description")||callback.searchParams.get("error");
    if(errorDescription){message(decodeURIComponent(errorDescription.replace(/\+/g," ")),true);return}
    const code=callback.searchParams.get("code");
    if(code){
      const {data,error}=await supabase.auth.exchangeCodeForSession(code);
      if(error)throw error;
      if(data.session)showAccount(data.user);
      else message("OAuth returned successfully, but no session was created.",true);
      return;
    }
    const hash=new URLSearchParams(callback.hash.replace(/^#/,""));
    const accessToken=hash.get("access_token"),refreshToken=hash.get("refresh_token");
    if(accessToken&&refreshToken){
      const {data,error}=await supabase.auth.setSession({access_token:accessToken,refresh_token:refreshToken});
      if(error)throw error;
      if(data.session){showAccount(data.user);if(hash.get("type")==="recovery")$("recoveryForm").hidden=false}
      return;
    }
    message("OAuth callback received without an authorization code or session tokens.",true);
  }catch(error){message(error.message||"Unable to finish OAuth sign-in.",true)}
}
if(window.flightdeckBuildInfo?.onOAuthCallback)window.flightdeckBuildInfo.onOAuthCallback(handleOAuthCallback);
$("googleBtn").addEventListener("click",()=>oauth("google"));$("discordBtn").addEventListener("click",()=>oauth("discord"));
$("switchBtn").addEventListener("click",()=>setMode(mode==="login"?"signup":"login"));
$("authForm").addEventListener("submit",async e=>{e.preventDefault();if(!ready())return;const email=$("email").value.trim(),password=$("password").value;const btn=$("submitBtn");btn.disabled=true;try{let result;if(mode==="signup"){result=await supabase.auth.signUp({email,password,options:{data:{display_name:$("fullName").value.trim()},emailRedirectTo:oauthRedirect()}});if(result.error)message(result.error.message,true);else if(result.data.session)showAccount(result.data.user);else message("Account created. Check your email to confirm your address, then sign in.");}else result=await supabase.auth.signInWithPassword({email,password});if(result.error)message(result.error.message,true);else if(result.data.session)showAccount(result.data.user)}catch(err){message(err.message||"Sign-in failed.",true)}finally{btn.disabled=false}});
$("forgotBtn").addEventListener("click",async()=>{if(!ready())return;const email=$("email").value.trim();if(!email){message("Enter your email address first.",true);return}const {error}=await supabase.auth.resetPasswordForEmail(email,{redirectTo:oauthRedirect()});message(error?error.message:"If an account exists for that email, a password-reset link has been sent.",!!error)});
function showAccount(user){sessionStorage.setItem("flightdeck.auth.gate","1");const pilotId=user.user_metadata?.simbrief_pilot_id;if(pilotId)localStorage.setItem("flightdeck.simbrief.userid.v1",pilotId);$("authCard").style.display="none";$("accountCard").style.display="block";$("userName").textContent=user.user_metadata?.display_name||user.user_metadata?.full_name||user.email?.split("@")[0]||"Pilot";$("userEmail").textContent=user.email||"Email not shared by provider";$("userProvider").textContent="Signed in · "+(user.app_metadata?.provider||"email");$("avatar").src=user.user_metadata?.avatar_url||user.user_metadata?.picture||"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='32' fill='%23274a56'/%3E%3Ctext x='32' y='42' font-size='30' text-anchor='middle' fill='%2370d4e4'%3E✈%3C/text%3E%3C/svg%3E"}
$("signOutBtn").addEventListener("click",async()=>{if(supabase)await supabase.auth.signOut();sessionStorage.removeItem("flightdeck.auth.gate");$("accountCard").style.display="none";$("authCard").style.display="block";setMode("login")});
// The dashboard sends visitors here with ?next=#page, so a saved session continues straight back.
const next=new URLSearchParams(location.search).get("next");
const dashboard="index.html"+(/^#[a-z]+$/.test(next||"")?next:"");
// Read before the auth client removes it from the address.
const recovering=location.hash.includes("type=recovery");
$("continueBtn").addEventListener("click",()=>location.href=dashboard);
$("accountSettingsBtn").addEventListener("click",()=>location.href="account-settings.html");
$("recoveryForm").addEventListener("submit",async e=>{e.preventDefault();const {error}=await supabase.auth.updateUser({password:$("recoveryPassword").value});if(error){$("accountMessage").textContent=error.message}else{$("recoveryForm").hidden=true;$("accountMessage").textContent="Password updated."}$("accountMessage").style.display="block"});
setMode("login");
if(supabase){
  // Registered before getSession so a password-reset link is not missed.
  supabase.auth.onAuthStateChange((event,session)=>{if(session)showAccount(session.user);if(event==="PASSWORD_RECOVERY")$("recoveryForm").hidden=false});
  const {data:{session}}=await supabase.auth.getSession();if(session){showAccount(session.user);if(next&&!recovering&&$("recoveryForm").hidden)location.replace(dashboard)}
}else message("Accounts are not configured. Check auth-config.js.",true);
