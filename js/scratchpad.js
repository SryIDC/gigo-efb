// The ATC scratchpad: pages of handwriting, kept in this browser.
import { $, toast } from "./ui.js";

const SCRATCH_KEY = "flightdeck.atc.scratchpad.pages.v1";
const SCRATCH_LEGACY_KEY = "flightdeck.atc.scratchpad.v1";
let scratchCanvas, scratchCtx, scratchDpr = 1, scratchTool = "pen", scratchDrawing = false, scratchLast = null, scratchSized = false;
let scratchUndoStack = [], scratchPages = [], scratchActivePage = 0;
function scratchLoadPages() {
  try { const saved=JSON.parse(localStorage.getItem(SCRATCH_KEY)||"null"); if(saved?.pages?.length){scratchPages=saved.pages;scratchActivePage=Math.max(0,Math.min(saved.active||0,scratchPages.length-1));return;} } catch {}
  let legacy=""; try { legacy=localStorage.getItem(SCRATCH_LEGACY_KEY)||""; } catch {}
  scratchPages=[{id:1,name:"Page 1",data:legacy}]; scratchActivePage=0; scratchPersistPages();
}
function scratchPersistPages() { try { localStorage.setItem(SCRATCH_KEY,JSON.stringify({pages:scratchPages,active:scratchActivePage})); return true; } catch { const status=$("scratchSaved"); if(status)status.textContent="Storage full. Delete a page to save new notes."; return false; } }
function scratchSave() {
  if(!scratchSized||!scratchPages.length)return;
  try { scratchPages[scratchActivePage].data=scratchCanvas.toDataURL("image/png"); if(scratchPersistPages())$("scratchSaved").textContent="All pages saved locally"; }
  catch { $("scratchSaved").textContent="Autosave unavailable"; }
}
function scratchRenderPageTabs() {
  const host=$("scratchPages"); if(!host)return; host.innerHTML="";
  scratchPages.forEach((page,index)=>{const btn=document.createElement("button");btn.type="button";btn.className="btn small scratch-page-tab"+(index===scratchActivePage?" active":"");btn.textContent=page.name;btn.setAttribute("role","tab");btn.setAttribute("aria-selected",String(index===scratchActivePage));btn.onclick=()=>scratchSwitchPage(index);host.appendChild(btn);});
}
function scratchSwitchPage(index) {
  if(index===scratchActivePage||index<0||index>=scratchPages.length)return;
  scratchSave();scratchActivePage=index;scratchUndoStack=[];scratchRenderPageTabs();scratchClearCanvas();
  scratchLoadImage(scratchPages[index].data,()=>$("scratchSaved").textContent="Page "+(index+1)+" loaded");
}
function scratchClearCanvas() {
  if(!scratchCtx||!scratchCanvas)return;
  scratchCtx.save();scratchCtx.setTransform(1,0,0,1,0,0);scratchCtx.globalCompositeOperation="source-over";scratchCtx.globalAlpha=1;
  scratchCtx.clearRect(0,0,scratchCanvas.width,scratchCanvas.height);scratchCtx.fillStyle="#0b121b";scratchCtx.fillRect(0,0,scratchCanvas.width,scratchCanvas.height);scratchCtx.restore();
}
function scratchSnapshot() {
  if (!scratchCanvas) return;
  scratchUndoStack.push(scratchCanvas.toDataURL("image/png"));
  if (scratchUndoStack.length > 20) scratchUndoStack.shift();
}
function scratchLoadImage(src, after) {
  if (!src || !scratchCtx) return after?.();
  const img = new Image();
  img.onload = () => { scratchCtx.save(); scratchCtx.setTransform(1,0,0,1,0,0); scratchCtx.globalAlpha=1; scratchCtx.globalCompositeOperation="source-over"; scratchCtx.fillStyle="#0b121b"; scratchCtx.fillRect(0,0,scratchCanvas.width,scratchCanvas.height); const scale=Math.min(scratchCanvas.width/img.width,scratchCanvas.height/img.height); scratchCtx.drawImage(img,0,0,img.width*scale,img.height*scale); scratchCtx.restore(); after?.(); };
  img.onerror = () => after?.(); img.src = src;
}
function setupScratchpad() {
  scratchCanvas = $("scratchCanvas"); if (!scratchCanvas || scratchCanvas.dataset.ready) return;
  scratchCanvas.dataset.ready = "1";
  scratchCtx = scratchCanvas.getContext("2d");
  // The page's saved drawing is the source, never the canvas: a hidden page has no size, and
  // reading the canvas back at that moment would replace the drawing with an empty one.
  const resize = () => {
    const rect = scratchCanvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
    if (!width || !height || (scratchCanvas.width === width && scratchCanvas.height === height && scratchSized)) return;
    if (scratchDrawing) finish();
    scratchSized = true;
    scratchCanvas.width = width; scratchCanvas.height = height;
    scratchCtx.setTransform(dpr,0,0,dpr,0,0); scratchCtx.lineCap = "round"; scratchCtx.lineJoin = "round";
    scratchClearCanvas();
    scratchLoadImage(scratchPages[scratchActivePage]?.data);
  };
  scratchLoadPages(); new ResizeObserver(resize).observe(scratchCanvas.parentElement);
  document.querySelectorAll("[data-scratch-tool]").forEach(btn => btn.addEventListener("click", () => {
    scratchTool = btn.dataset.scratchTool;
    document.querySelectorAll("[data-scratch-tool]").forEach(b => { const active=b===btn; b.classList.toggle("active",active); b.setAttribute("aria-pressed",String(active)); });
  }));
  const point = e => { const r=scratchCanvas.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top}; };
  const begin = e => { if(e.button!==undefined&&e.button!==0)return; e.preventDefault(); scratchSnapshot(); scratchDrawing=true; scratchLast=point(e); scratchCanvas.setPointerCapture?.(e.pointerId); scratchCtx.beginPath(); scratchCtx.moveTo(scratchLast.x,scratchLast.y); scratchCtx.globalCompositeOperation=scratchTool==="eraser"?"destination-out":"source-over"; scratchCtx.strokeStyle=scratchTool==="pencil"?"#c8d4df":$("scratchColor").value; scratchCtx.globalAlpha=scratchTool==="pencil"?.72:1; scratchCtx.lineWidth=Number($("scratchSize").value)*(scratchTool==="eraser"?3:scratchTool==="pencil"?.65:1); scratchCtx.lineTo(scratchLast.x+.1,scratchLast.y+.1); scratchCtx.stroke(); };
  const move = e => { if(!scratchDrawing)return; const p=point(e); scratchCtx.beginPath(); scratchCtx.moveTo(scratchLast.x,scratchLast.y); scratchCtx.lineTo(p.x,p.y); scratchCtx.stroke(); scratchLast=p; };
  const finish = () => { if(!scratchDrawing)return; scratchDrawing=false; scratchLast=null; scratchCtx.globalAlpha=1; scratchCtx.globalCompositeOperation="source-over"; scratchSave(); };
  scratchCanvas.addEventListener("pointerdown",begin); scratchCanvas.addEventListener("pointermove",move); scratchCanvas.addEventListener("pointerup",finish); scratchCanvas.addEventListener("pointercancel",finish); scratchCanvas.addEventListener("pointerleave",e=>{if(!e.buttons)finish();});
  $("scratchUndo").onclick = () => { const prev=scratchUndoStack.pop(); if(prev) scratchLoadImage(prev,scratchSave); else toast("Nothing to undo."); };
  $("scratchClear").onclick = () => { scratchSnapshot(); scratchClearCanvas(); scratchSave(); };
  $("scratchAddPage").onclick = () => { scratchSave(); scratchPages.push({id:Date.now(),name:"Page "+(Math.max(...scratchPages.map(p=>Number(p.name.match(/\d+/)?.[0])||0))+1),data:""}); scratchActivePage=scratchPages.length-1; scratchUndoStack=[]; scratchRenderPageTabs(); scratchClearCanvas(); scratchSave(); };
  $("scratchDeletePage").onclick = () => { if(scratchPages.length<=1){scratchClearCanvas();scratchSave();return;} scratchPages.splice(scratchActivePage,1); scratchActivePage=Math.max(0,scratchActivePage-1); scratchUndoStack=[]; scratchRenderPageTabs(); scratchClearCanvas(); scratchLoadImage(scratchPages[scratchActivePage].data,scratchSave); };
  scratchRenderPageTabs();
}
export function renderRadio() { setupScratchpad(); }
