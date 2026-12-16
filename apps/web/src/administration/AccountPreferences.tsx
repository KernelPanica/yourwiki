import {selectedColorMode} from '@yourworkspace/tokens/palettes';
import {useEffect,useId,useRef,useState} from 'react';
import UiIcon from '../UiIcon.tsx';
import {GuidePreferences} from '../Onboarding.tsx';
import {Notice,tr,useWorkspace} from './shared.tsx';
import {applyPreferences,installedTheme,type Preferences} from '../preferences.ts';
import {languageFor} from '../i18n.ts';
import LoadingSkeleton from '../LoadingSkeleton.tsx';
import AccentPicker from './AccentPicker.tsx';
import '../account-profile.css';
import '../account-compact.css';
export {applyPreferences} from '../preferences.ts';

export default function AccountPreferences({csrf,onSessionLost}:{csrf:string;onSessionLost:()=>void}){
 const s=useWorkspace<Preferences>('/api/account/preferences',onSessionLost);
 const [saved,setSaved]=useState(false),[draftAvatar,setDraftAvatar]=useState<string|null|undefined>(undefined);
 const file=useRef<HTMLInputElement|null>(null),saving=useRef(false),motionHint=useId();
 const p=s.value,theme=installedTheme(p?.theme),photo=draftAvatar===undefined?p?.avatar:draftAvatar;
 useEffect(()=>{if(p)applyPreferences(p);},[p]);
 async function change(value:Partial<Preferences>){
  if(!p||saving.current)return;
  saving.current=true;
  const next={...p,...value};
  s.setValue(next);setSaved(false);
  const result=await s.mutate<Preferences>('/api/account/preferences',{...next,animations:!!next.animations,baseRevision:p.revision},csrf,'PUT');
  saving.current=false;
  if(!result){s.setValue(p);return;}
  s.setValue(result);setSaved(true);
  if('avatar' in value)setDraftAvatar(undefined);
  const language=result.language==='auto'?languageFor(navigator.language):result.language;
  if(document.documentElement.lang!==language)location.reload();
 }
 async function avatar(selected:File|undefined){
  if(!selected)return;
  if(!['image/png','image/jpeg','image/webp'].includes(selected.type)||selected.size>8*1024*1024){s.setError(new Error('AVATAR_SIZE'));return;}
  try{
   const bitmap=await createImageBitmap(selected),canvas=document.createElement('canvas');
   canvas.width=160;canvas.height=160;
   const context=canvas.getContext('2d')!,size=Math.min(bitmap.width,bitmap.height);
   context.drawImage(bitmap,(bitmap.width-size)/2,(bitmap.height-size)/2,size,size,0,0,160,160);
   bitmap.close();setDraftAvatar(canvas.toDataURL('image/webp',.8));setSaved(false);
  }catch(e){s.setError(e);}
 }
 if(!p)return <section className="preferences"><LoadingSkeleton/><Notice error={s.error}/></section>;
 return <><section className="preferences account-preferences account-profile-settings">
  <header><h2>{tr('Личные настройки','Personal settings')}</h2></header>
   <fieldset disabled={s.pending}>
    <legend className="sr-only">{tr('Настройки интерфейса','Interface settings')}</legend>
    <div className="account-profile-row account-profile-select">
     <span id="account-language-label">{tr('Язык интерфейса','Interface language')}</span>
     <div className="account-language-switcher" role="group" aria-labelledby="account-language-label">
      {(['auto','ru','en'] as const).map(language=><button key={language} type="button" lang={language==='auto'?undefined:language} aria-pressed={p.language===language} title={language==='auto'?tr('По браузеру','Browser language'):language==='ru'?'Русский':'English'} onClick={()=>{if(p.language!==language)void change({language});}}>{language==='auto'?tr('Авто','Auto'):language.toUpperCase()}</button>)}
     </div>
    </div>
    {/* installed-theme-control:start */}
    {String(selectedColorMode)==='adaptive'&&<div className="account-profile-row account-profile-select">
     <label htmlFor="account-theme">{tr('Оформление','Appearance')}</label>
     <select id="account-theme" value={theme} onChange={event=>{
      void change({theme:event.target.value as Preferences['theme']});
     }}>
      <option value="auto">{tr('Системная тема','System theme')}</option><option value="light">{tr('Светлая','Light')}</option><option value="dark">{tr('Тёмная','Dark')}</option><option value="terminal">{tr('Терминал (TUI)','Terminal (TUI)')}</option>
     </select>
    </div>}
    {/* installed-theme-control:end */}
    <div className="account-profile-row"><AccentPicker/></div>
    <div className="account-profile-row account-profile-motion-row">
     <label className="account-profile-motion">
      <input className="account-profile-switch" type="checkbox" role="switch" aria-describedby={motionHint} checked={theme!=='terminal'&&!!p.animations} disabled={theme==='terminal'} onChange={event=>void change({animations:Number(event.target.checked)})}/>
      <span>{tr('Анимации интерфейса','Interface motion')}</span>
     </label>
     <p id={motionHint} className="muted account-profile-hint">{theme==='terminal'?tr('В теме TUI движется только символ загрузки.','In TUI, only the loading character moves.'):tr('Системная настройка уменьшения движения действует всегда.','Your system’s reduced motion setting always applies.')}</p>
    </div>
    <div className="account-profile-row"><GuidePreferences variant="profile"/></div>

   </fieldset>
   <footer className="account-save"><span role="status">{s.pending?tr('Сохранение…','Saving…'):saved?tr('Настройки сохранены','Preferences saved'):tr('Настройки интерфейса сохраняются автоматически','Interface settings are saved automatically')}</span></footer>
  <Notice error={s.error}/>
 </section>
 <section className="preferences account-preferences account-profile-photo">
  <header><h2>{tr('Фотография профиля','Profile photo')}</h2></header>
  <form onSubmit={event=>{event.preventDefault();if(draftAvatar!==undefined)void change({avatar:draftAvatar});}}>
   <fieldset disabled={s.pending}><legend className="sr-only">{tr('Фотография профиля','Profile photo')}</legend>
    <div className="account-photo-row">
     {photo?<img className="profile-avatar" src={photo} alt={tr('Ваш аватар','Your avatar')} width="64" height="64"/>:<span className="account-photo-placeholder" aria-hidden="true"><UiIcon name="user" size={28}/></span>}
     <div><p className="muted">PNG, JPEG, WebP · {tr('до 8 МБ','up to 8 MB')}</p>
      <div className="account-photo-actions"><button type="button" onClick={()=>file.current?.click()}>{tr('Загрузить фото','Upload photo')}</button>{photo&&<button type="button" onClick={()=>{setDraftAvatar(null);setSaved(false);}}>{tr('Удалить','Remove')}</button>}</div>
      {draftAvatar!==undefined&&<div className="account-photo-actions account-photo-save"><button type="submit" disabled={s.pending}>{tr('Сохранить фото','Save photo')}</button><button type="button" disabled={s.pending} onClick={()=>setDraftAvatar(undefined)}>{tr('Отменить','Cancel')}</button></div>}
      <input ref={file} type="file" hidden aria-label={tr('Аватар (PNG, JPEG, WebP)','Avatar (PNG, JPEG, WebP)')} accept="image/png,image/jpeg,image/webp" onChange={event=>{void avatar(event.target.files?.[0]);event.target.value='';}}/>
     </div>
    </div>
   </fieldset>
  </form>
 </section></>;
}
