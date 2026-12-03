// Apply the Zuno mod edits to the extracted assets: node apply-edits.mjs <origDir> <outDir> <modJs>
import fs from "node:fs";
import path from "node:path";

const [, , origDir, outDir, modJs] = process.argv;
const A = (f) => fs.readdirSync(path.join(origDir, "assets")).find((n) => n.startsWith(f) && n.endsWith(".js"));

function edit(file, pairs) {
  let s = fs.readFileSync(path.join(origDir, file), "utf8");
  for (const [from, to, note] of pairs) {
    const count = s.split(from).length - 1;
    if (count !== 1) throw new Error(`${file}: expected 1 match for ${note}, found ${count}`);
    s = s.replace(from, () => to);
  }
  const out = path.join(outDir, file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, s);
  console.log(`edited ${file} (${pairs.length} changes)`);
  return s;
}

// Shared chunk: route IPC through the mod, expose the download queue.
const global = edit(`assets/${A("global-")}`, [
  [
    "async function L(n,i={},l){return window.__TAURI_INTERNALS__.invoke(n,i,l)}",
    "async function L(n,i={},l){return window.__zunoInvoke?window.__zunoInvoke(n,i,l):window.__TAURI_INTERNALS__.invoke(n,i,l)}",
    "invoke wrapper",
  ],
]);
fs.appendFileSync(
  path.join(outDir, `assets/${A("global-")}`),
  "\n;window.__zunoOffline={queue:DS,subscribe:cs,getState:jv};\n",
);

// Main chunk: expose the player, add the two slots, drop the Last.fm button.
edit(`assets/${A("main-")}`, [
  ["const be=new iM,", "const be=new iM,__zunoExp=(window.__zunoPlayer=be,window.__zunoGetTabs=()=>fe),", "player facade"],
  [
    'a.jsx("div",{className:"min-w-0",children:a.jsx(iD,{})})',
    'a.jsxs("div",{className:"flex min-w-0 items-center gap-3",children:[a.jsx("div",{id:"zuno-autodl-slot",className:"shrink-0"}),a.jsx("div",{className:"min-w-0 flex-1",children:a.jsx(iD,{})})]})',
    "player bar slot",
  ],
  [
    'children:a.jsxs("div",{className:"flex min-h-0 flex-1 flex-col",children:[a.jsx("div",{className:F("flex shrink-0 items-center gap-0.5 rounded-full',
    'children:a.jsxs("div",{className:"flex min-h-0 flex-1 flex-col",children:[a.jsx("div",{id:"zuno-downloads-slot",className:"shrink-0"}),a.jsx("div",{className:F("flex shrink-0 items-center gap-0.5 rounded-full',
    "sidebar slot",
  ],
  ['oe=os("lastfm")', "oe=!1", "Last.fm title-bar button"],
  // Header backdrop on every page (for the music video), kept mounted across pages.
  [
    'w?a.jsx("span",{className:"pointer-events-none absolute inset-x-0 top-0 h-[22rem] overflow-hidden [mask-image:linear-gradient(to_bottom,background_25%,transparent)] rounded-tl-lg","aria-hidden":"true","data-fx":"ambient",children:a.jsx("span",{className:"absolute -inset-x-1/4 -top-1/2 bottom-0 opacity-40",children:a.jsx(fk,{artworkUrl:w,saturate:2,className:"size-full"})})},w):null',
    'a.jsx("span",{className:"pointer-events-none absolute inset-x-0 top-0 h-[22rem] overflow-hidden [mask-image:linear-gradient(to_bottom,background_25%,transparent)] rounded-tl-lg","aria-hidden":"true","data-fx":"ambient",children:w?a.jsx("span",{className:"absolute -inset-x-1/4 -top-1/2 bottom-0 opacity-40",children:a.jsx(fk,{artworkUrl:w,saturate:2,className:"size-full"})},w):null},"zuno-ambient")',
    "ambient backdrop on every page",
  ],
  // Start on Browse > Downloads (the mod decides; falls back to Zuno's own behaviour).
  [
    'const[d,h]=p.useState(()=>Tl?.tabs.map(l1)??[{id:"1",view:"home"}]),[f,b]=p.useState(()=>Tl?.activeTabId??"1"),[y,x]=p.useState(()=>Tl?.nextTabId??2)',
    'const[d,h]=p.useState(()=>window.__zunoStart?window.__zunoStart(Tl?.tabs.map(l1),Tl?.activeTabId,Tl?.nextTabId).tabs:Tl?.tabs.map(l1)??[{id:"1",view:"home"}]),[f,b]=p.useState(()=>window.__zunoStart&&window.__zunoStart.last?window.__zunoStart.last.active:Tl?.activeTabId??"1"),[y,x]=p.useState(()=>window.__zunoStart&&window.__zunoStart.last?window.__zunoStart.last.next:Tl?.nextTabId??2)',
    "start on downloads",
  ],
  // Tooltip edge-clamp loop (React error #185): settle on whole pixels, ignore sub-pixel jitter.
  ["J!==d&&h(J)", "Math.abs(Math.round(J)-d)>1&&h(Math.round(J))", "tooltip clamp loop"],
  ['{id:"lastfm",label:"Last.fm scrobbling",description:"Shortcut for scrobbling. Hiding it leaves it as it is."},', "", "Last.fm toolbar setting"],
]);

// Settings: hide the Last.fm section and its search entry.
edit(`assets/${A("SettingsPage-")}`, [
  ['e.jsxs("section",{className:x,"aria-labelledby":"lastfm-settings-title",', '!1&&e.jsxs("section",{className:x,"aria-labelledby":"lastfm-settings-title",', "Last.fm settings section"],
  ['{tab:"about",category:"Account",title:"Last.fm",description:"Connect Last.fm and scrobble plays."},', "", "Last.fm search entry"],
]);

// Downloads tab: sort buttons beside "Remove all", plays and last-played on each row.
edit(`assets/${A("BrowsePage-")}`, [
  [
    'o=F(),i=l.useMemo(()=>Object.values(o.entries).sort((e,t)=>t.downloadedAt-e.downloadedAt),[o.entries])',
    'o=F(),[zuS,zuSS]=l.useState(()=>window.__zunoDl?window.__zunoDl.mode():"downloaded"),i=l.useMemo(()=>{const zl=Object.values(o.entries).sort((e,t)=>t.downloadedAt-e.downloadedAt);return window.__zunoDl?window.__zunoDl.sort(zl,zuS):zl},[o.entries,zuS])',
    "downloads sort state",
  ],
  [
    's.jsx("button",{type:"button",onClick:()=>{if(m){Q(),h(!1);return}h(!0)}',
    's.jsx("div",{className:"ml-auto flex flex-wrap items-center gap-1.5",role:"group","aria-label":"Sort downloads",children:[["plays","Most played"],["recent","Recently played"],["downloaded","Newest downloads"]].map(([zk,zt])=>s.jsx("button",{type:"button","aria-pressed":zuS===zk,onClick:()=>{zuSS(zk),window.__zunoDl&&window.__zunoDl.setMode(zk)},className:B("rounded-full px-3.5 py-2 text-sm font-medium transition-colors","focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",zuS===zk?"bg-primary text-primary-foreground":"bg-card text-muted-foreground hover:text-foreground"),children:zt},zk))}),s.jsx("button",{type:"button",onClick:()=>{if(m){Q(),h(!1);return}h(!0)}',
    "sort buttons",
  ],
  [
    'children:P(e.byteLength)})},e.track.id))',
    'children:window.__zunoDl?window.__zunoDl.label(e.track.id,P(e.byteLength),zuS):P(e.byteLength)})},e.track.id))',
    "row play stats",
  ],
]);

// index.html: load the mod before the app.
// Minified: the script lives in the gaps of Zuno's embedded file area, where space is tight.
const esbuild = (await import("node:module")).createRequire(import.meta.url)("esbuild"); // npm install esbuild
const mod = esbuild.transformSync(fs.readFileSync(modJs, "utf8"), { minify: true, target: "es2017", legalComments: "none" }).code.replace(/<\/script/gi, "<\\/script");
edit("index.html", [
  ["<title>Zuno</title>", `<title>Zuno</title>\n    <script>\n${mod}\n    </script>`, "mod script"],
]);
