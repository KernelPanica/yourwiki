import type {CSSProperties} from 'react';
export type IconName='info'|'edit'|'menu'|'close'|'chevron'|'dashboard'|'files'|'recent'|'settings'|'user'|'logout'|'panel'|'grip'|'plus'|'upload'|'folder'|'search'|'arrow'|'comments'|'history'|'sparkles'|'paperclip'|'shield'|'trash'|'external'|'move'|'document'|'spreadsheet'|'presentation'|'markdown'|'pdf'|'canvas'|'diagram'|'image'|'archive'|'code'|'fullscreen'|'restore'|'hand';
import {renderStudioIcon} from '@yourworkspace/shell-ui';
const studioNames:Record<IconName,string>={info:'Article',edit:'PencilSimple',menu:'List',close:'X',chevron:'CaretDown',dashboard:'SquaresFour',files:'Files',recent:'ClockCounterClockwise',settings:'GearSix',user:'User',logout:'SignOut',panel:'SidebarSimple',grip:'DotsThree',plus:'Plus',upload:'ArrowUp',folder:'Folder',search:'MagnifyingGlass',arrow:'ArrowLeft',comments:'ChatCircle',history:'ClockCounterClockwise',sparkles:'Lightning',paperclip:'Link',shield:'ShieldCheck',trash:'ArchiveTray',external:'ArrowSquareOut',move:'ArrowRight',document:'FileText',spreadsheet:'Table',presentation:'Desktop',markdown:'FileText',pdf:'FileText',canvas:'SquaresFour',diagram:'TreeStructure',image:'Camera',archive:'ArchiveTray',code:'Code',fullscreen:'ArrowsOut',restore:'ArrowsIn',hand:'User'};
const terminalGlyphs:Record<IconName,string>={
 info:'ⓘ',edit:'✎',menu:'≡',close:'×',chevron:'⌄',dashboard:'◔',files:'▤',
 recent:'◴',settings:'⚙︎',user:'◎',logout:'⇥',panel:'◫',grip:'⋮',plus:'+',
 upload:'↑',folder:'▰',search:'⌕',arrow:'←',comments:'◩',history:'↶',sparkles:'✧',
 paperclip:'⤷',shield:'◇',trash:'⌫',external:'↗',move:'→',document:'▤',
 spreadsheet:'▦',presentation:'▣',markdown:'↧',pdf:'▧',canvas:'⊞',diagram:'⌘',
 image:'▨',archive:'▥',code:'‹›',fullscreen:'⛶',restore:'⊡',hand:'✋︎',
};
export default function UiIcon({name,size=20,style}:{name:IconName;size?:number;style?:CSSProperties}){return <><span data-icon={name} className="ui-icon ui-icon-vector" style={{display:'inline-flex',width:size,height:size,flexShrink:0,...style}} aria-hidden="true" dangerouslySetInnerHTML={{__html:renderStudioIcon(studioNames[name],size)}}/><span className="ui-icon ui-icon-terminal" aria-hidden="true" style={{width:size,height:size,fontSize:size,...style}}>{terminalGlyphs[name]}</span></>;}
