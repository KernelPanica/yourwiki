import {resolveTheme} from '@yourworkspace/client/theme';
import {selectedColorMode} from '@yourworkspace/tokens/palettes';
export type Preferences={language:'auto'|'ru'|'en';theme:'auto'|'light'|'dark'|'terminal';animations:number;avatar:string|null;revision:number};
export function installedTheme(theme:Preferences['theme']|undefined):Preferences['theme']{return String(selectedColorMode)==='adaptive'?theme??'auto':selectedColorMode as 'light'|'dark';}
let preference: Preferences['theme'] = 'auto';
let device: MediaQueryList | undefined;
function paintTheme() {
 const root=document.documentElement;
 const next=resolveTheme(selectedColorMode,preference,device?.matches??false,'terminal');
 if(root.dataset.theme===next)return;
 root.dataset.themeChanging='true';
 if(themeFrame!==undefined)cancelAnimationFrame(themeFrame);
 root.dataset.theme=next;
 themeFrame=requestAnimationFrame(()=>{themeFrame=requestAnimationFrame(()=>{delete root.dataset.themeChanging;themeFrame=undefined;});});
}
let themeFrame:number|undefined;
export function applyThemePreference(theme:Preferences['theme']|undefined) {
 preference=installedTheme(theme);
 if(!device&&window.matchMedia){
   device=window.matchMedia('(prefers-color-scheme: dark)');
   device.addEventListener('change',paintTheme);
 }
 paintTheme();
}
export function applyPreferences(p:Preferences){
 const theme=installedTheme(p.theme),root=document.documentElement;
 applyThemePreference(theme);
 root.dataset.animations=theme!=='terminal'&&p.animations?'on':'off';
 window.dispatchEvent(new CustomEvent('yourwiki:preferences',{detail:{avatar:p.avatar}}));
 try{localStorage.setItem('yourwiki.preferences',JSON.stringify({language:p.language,theme:p.theme,animations:p.animations}));}catch{/* Appearance works without persistent browser storage. */}
}
