import {selectedColorMode} from '@yourworkspace/tokens/palettes';
export type Preferences={language:'auto'|'ru'|'en';theme:'auto'|'light'|'dark'|'terminal';animations:number;avatar:string|null;revision:number};
export function installedTheme(theme:Preferences['theme']|undefined):Preferences['theme']{return String(selectedColorMode)==='adaptive'?theme??'auto':selectedColorMode as 'light'|'dark';}
let themeFrame:number|undefined;
export function applyPreferences(p:Preferences){
 const theme=installedTheme(p.theme),root=document.documentElement,changed=root.dataset.theme!==theme;
 // Cross-fading foreground and background produces unreadable intermediate
 // colours. Snap theme colours, then restore ordinary interaction transitions.
 if(changed){root.dataset.themeChanging='true';if(themeFrame!==undefined)cancelAnimationFrame(themeFrame);}
 root.dataset.theme=theme;root.dataset.animations=theme!=='terminal'&&p.animations?'on':'off';
 if(changed)themeFrame=requestAnimationFrame(()=>{themeFrame=requestAnimationFrame(()=>{delete root.dataset.themeChanging;themeFrame=undefined;});});
 window.dispatchEvent(new CustomEvent('yourwiki:preferences',{detail:{avatar:p.avatar}}));
 try{localStorage.setItem('yourwiki.preferences',JSON.stringify({language:p.language,theme:theme,animations:p.animations}));}catch{/* Appearance works without persistent browser storage. */}
}
